/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/*
 * QuickJS - compiler/fuse.c
 *
 * qjsx: fused opcodes (engine change AP). Two sequences of the final
 * bytecode of a function become one instruction each:
 *
 *   get_locI  get_locA | get_argA  get_length  lt  if_false8 L     6 bytes
 *       -> loop_lt_length I, A, L             the test of an index loop:
 *                                             'i < array.length'
 *   lt | lte | gt | gte | eq | neq | strict_eq | strict_neq  if_false8 L
 *       -> cmp_jf8 kind, L                    3 bytes: a comparison, then a
 *                                             jump when it is false
 *
 * Each fused instruction has the size of the sequence it replaces: no
 * offset moves, so the jumps, the catch offsets and the debug positions
 * stay right, and the interpreter skips the byte loop_lt_length leaves
 * unused. The fused instruction does the work of the sequence in one
 * dispatch, and reads the two variables of the loop test where they are,
 * without copying them on the stack (no reference count changed).
 *
 * The pass runs last, after compute_stack_size(): the stack depth of the
 * fused code is never larger, and compute_stack_size() follows only the
 * jumps it knows. A sequence is left as it is when:
 *   - a jump lands inside it (only its first instruction may be a target);
 *   - a debugger stop (statement or return) lies inside it: the debugger
 *     stops at the start of an instruction only;
 *   - the function has a 'with' instruction (its jump offsets are read
 *     here by no one: the whole function is left as it is).
 */

#include "quickjs-internal.h"
#include "compiler/compiler.h"

/* the index of a short get_locN (0 to 3), or -1 */
static int fuse_short_loc(int op)
{
    if (op >= OP_get_loc0 && op <= OP_get_loc3)
        return op - OP_get_loc0;
    return -1;
}

/* the index of a short get_argN (0 to 3), or -1 */
static int fuse_short_arg(int op)
{
    if (op >= OP_get_arg0 && op <= OP_get_arg3)
        return op - OP_get_arg0;
    return -1;
}

/* TRUE for the comparisons cmp_jf8 knows */
static BOOL fuse_is_compare(int op)
{
    switch (op) {
    case OP_lt:
    case OP_lte:
    case OP_gt:
    case OP_gte:
    case OP_eq:
    case OP_neq:
    case OP_strict_eq:
    case OP_strict_neq:
        return TRUE;
    default:
        return FALSE;
    }
}

/* Marks in 'blocked' (one byte per byte of bytecode) the positions where a
   jump lands and those of the debugger stops. FALSE when the function has
   a jump whose offset this pass does not read (the 'with' instructions). */
static BOOL fuse_mark_blocked(JSFunctionDef *fd, const uint8_t *bc, int len,
                              uint8_t *blocked)
{
    int pos = 0;
    int i;

    /* the targets of the jumps (their offsets count from the byte after
       the opcode) */
    while (pos < len) {
        int op = bc[pos];
        int target = -1;

        switch (short_opcode_info(op).fmt) {
        case OP_FMT_label:
        case OP_FMT_label_u16:
            target = pos + 1 + (int32_t)get_u32(bc + pos + 1);
            break;
        case OP_FMT_label8:
            target = pos + 1 + (int8_t)bc[pos + 1];
            break;
        case OP_FMT_label16:
            target = pos + 1 + (int16_t)get_u16(bc + pos + 1);
            break;
        case OP_FMT_atom_label_u8:
        case OP_FMT_atom_label_u16:
            return FALSE;
        default:
            break;
        }
        if (target >= 0 && target < len)
            blocked[target] = 1;
        pos += short_opcode_info(op).size;
    }

    /* the debugger stops (an expression position is not a stop) */
    for (i = 0; i < fd->debug_position_count; i++) {
        const JSDebugPosition *position = &fd->debug_positions[i];
        if (position->kind != JS_DEBUG_POSITION_EXPRESSION && position->pc < (uint32_t)len)
            blocked[position->pc] = 1;
    }
    return TRUE;
}

/* TRUE when nothing is marked strictly inside [start, start + size) */
static BOOL fuse_free_inside(const uint8_t *blocked, int start, int size)
{
    int i;

    for (i = start + 1; i < start + size; i++) {
        if (blocked[i])
            return FALSE;
    }
    return TRUE;
}

/* Rewrites the sequences of fd->byte_code in place. -1 only when out of
   memory. */
int fuse_opcodes(JSContext *ctx, JSFunctionDef *fd)
{
    uint8_t *bc = fd->byte_code.buf;
    int len = fd->byte_code.size;
    uint8_t *blocked;
    int pos;

    if (len == 0)
        return 0;
    blocked = js_mallocz(ctx, len + 1);
    if (!blocked)
        return -1;

    /* a function this pass cannot read: left as it is */
    if (!fuse_mark_blocked(fd, bc, len, blocked)) {
        js_free(ctx, blocked);
        return 0;
    }

    pos = 0;
    while (pos < len) {
        int op = bc[pos];

        /* the test of an index loop: get_locI get_locA|get_argA get_length
           lt if_false8 (6 bytes, every one a 1-byte opcode but the last) */
        if (pos + 6 <= len) {
            int index = fuse_short_loc(bc[pos]);
            int loc = fuse_short_loc(bc[pos + 1]);
            int arg = fuse_short_arg(bc[pos + 1]);
            BOOL is_loop = index >= 0 && (loc >= 0 || arg >= 0) &&
                           bc[pos + 2] == OP_get_length && bc[pos + 3] == OP_lt &&
                           bc[pos + 4] == OP_if_false8 &&
                           fuse_free_inside(blocked, pos, 6);
            if (is_loop) {
                /* the jump counted from the end of the 6 bytes */
                int target = pos + 5 + (int8_t)bc[pos + 5];
                int rel = target - (pos + 6);
                bc[pos] = OP_loop_lt_length;
                bc[pos + 1] = index;
                bc[pos + 2] = loc >= 0 ? loc : (0x80 | arg);
                put_u16(bc + pos + 3, (uint16_t)(int16_t)rel);
                bc[pos + 5] = OP_nop;   /* unused: skipped by the interpreter */
                pos += 6;
                continue;
            }
        }

        /* a comparison then if_false8 (3 bytes): the offset byte stays where
           it is, so the jump keeps its target */
        if (pos + 3 <= len && fuse_is_compare(op) && bc[pos + 1] == OP_if_false8 &&
            fuse_free_inside(blocked, pos, 3)) {
            bc[pos + 1] = op;
            bc[pos] = OP_cmp_jf8;
            pos += 3;
            continue;
        }

        pos += short_opcode_info(op).size;
    }

    js_free(ctx, blocked);
    return 0;
}
