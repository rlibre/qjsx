/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/*
 * QuickJS - compiler/tdz.c
 *
 * qjsx: removes the temporal dead zone checks the compiler can prove
 * useless. Not part of upstream QuickJS (engine change N).
 *
 * resolve_variables() turns every read of a local let / const / class into
 * OP_get_loc_check and every write into OP_put_loc_check: they throw a
 * ReferenceError while the variable is uninitialized. Most of them run long
 * after the declaration, in code that cannot be reached before it. This
 * pass, between resolve_variables() and resolve_labels(), finds them:
 *
 *   1. a forward data-flow analysis, "the variable is surely initialized",
 *      one bit per local variable, over the bytecode of the function (labels
 *      still symbolic):
 *        - OP_set_loc_uninitialized puts a variable in the dead zone:
 *          resolve_variables() has already turned each OP_enter_scope into
 *          one per lexical variable of the scope, and the function
 *          declarations of the scope into OP_fclosure + OP_put_loc (engine
 *          change AO: before it, this pass looked for OP_enter_scope, which
 *          it never met; the result was the same, the variables being
 *          uninitialized at the start of the function and the loops meeting
 *          at a label before their block);
 *        - OP_put_loc (the initialization of a declaration) and a
 *          successful OP_put_loc_check / OP_put_loc_check_init initialize;
 *        - at a label, a variable is initialized only if it is on every path
 *          that reaches it (intersection); the scan of the function is
 *          repeated until the states of the labels no longer change (loops);
 *        - a jump (if_false, if_true, goto, gosub, with_*) also reaches its
 *          label; goto, return, throw and ret end the path;
 *        - OP_catch: its handler can be reached from anywhere in the try
 *          block, where variables only become initialized (the scopes
 *          entered inside the try cannot be named by the handler): the state
 *          at OP_catch is the state of the handler;
 *        - OP_gosub (finally): the path goes on after it with its state (the
 *          finally block cannot uninitialize a variable visible there);
 *   2. each OP_get_loc_check / OP_put_loc_check on a variable surely
 *      initialized at that point becomes OP_get_loc / OP_put_loc, same size:
 *      nothing moves, and the optimizations of resolve_labels() (inc_loc,
 *      add_loc, set_loc, short opcodes) then apply as for 'var';
 *   3. (engine change AO) a variable that no instruction reads or writes
 *      any more but OP_get_loc / OP_put_loc / OP_set_loc, and that no
 *      closure captures, can never be seen in its dead zone: its
 *      OP_set_loc_uninitialized are removed (the code is copied without
 *      them, the labels moving with it, as compiler/fold.c does). The
 *      interpreter starts every local at undefined; in a loop's block the
 *      value of the previous turn stays until the first write of the turn.
 *      Only the debugger sees the difference: such a variable shows
 *      undefined, or its previous value, before its declaration (the
 *      program never reads it there: that is what was proven).
 *
 * Left as they are: closure variables (another function may read them
 * before the initialization: OP_get_var_ref_check), 'this' of a derived
 * class constructor (initialized by super(), possibly from an arrow
 * function), functions calling eval() directly, and code the scan does not
 * reach. When unsure, the check stays: a check left is only slower, a check
 * removed wrongly would let a program read an uninitialized variable.
 */

#include "quickjs-internal.h"
#include "compiler/compiler.h"

/* past this many words of label states (bits = variables x labels), the pass
   is not run: the checks stay */
#define TDZ_MAX_STATE_WORDS (1 << 20)
/* past this many scans without reaching a fixed point, the checks stay */
#define TDZ_MAX_SCANS 1000

typedef struct TdzState {
    JSFunctionDef *fd;
    int words;            /* uint32_t per state: (var_count + 31) / 32 */
    uint32_t *labels;     /* label_count states: what reaches each label */
    uint8_t *visited;     /* label_count flags: a path reached the label */
    uint32_t *current;    /* the state at the current instruction */
    BOOL changed;         /* a label state changed during this scan */
} TdzState;

static inline BOOL tdz_is_set(const uint32_t *state, int idx)
{
    return (state[idx >> 5] >> (idx & 31)) & 1;
}

static inline void tdz_set(uint32_t *state, int idx)
{
    state[idx >> 5] |= 1u << (idx & 31);
}

static inline void tdz_clear(uint32_t *state, int idx)
{
    state[idx >> 5] &= ~(1u << (idx & 31));
}

/* The current path reaches 'label': its state becomes the intersection of
   what reached it so far and the current state. */
static void tdz_reach(TdzState *t, int label)
{
    uint32_t *target = t->labels + (size_t)label * t->words;
    int i;

    if (!t->visited[label]) {
        memcpy(target, t->current, t->words * sizeof(uint32_t));
        t->visited[label] = 1;
        t->changed = TRUE;
        return;
    }
    for(i = 0; i < t->words; i++) {
        uint32_t meet = target[i] & t->current[i];
        if (meet != target[i]) {
            target[i] = meet;
            t->changed = TRUE;
        }
    }
}

/* One scan of the bytecode. When 'rewrite' is set, the checks on variables
   surely initialized are replaced; else only the label states change. */
static void tdz_scan(TdzState *t, BOOL rewrite)
{
    JSFunctionDef *fd = t->fd;
    uint8_t *bc = fd->byte_code.buf;
    int size = fd->byte_code.size;
    int pos, op, len, idx, label;
    BOOL reachable = TRUE;

    /* at the start of the function no variable is known to be initialized */
    memset(t->current, 0, t->words * sizeof(uint32_t));
    t->changed = FALSE;

    for(pos = 0; pos < size; pos += len) {
        op = bc[pos];
        len = opcode_info[op].size;

        /* a label: the paths that reach it meet; code after an end of path
           with no label reaching it is not analysed */
        if (op == OP_label) {
            label = get_u32(bc + pos + 1);
            if (reachable)
                tdz_reach(t, label);
            if (t->visited[label]) {
                memcpy(t->current, t->labels + (size_t)label * t->words,
                       t->words * sizeof(uint32_t));
                reachable = TRUE;
            } else {
                reachable = FALSE;
            }
            continue;
        }
        if (!reachable)
            continue;

        switch(op) {
        case OP_set_loc_uninitialized:
            tdz_clear(t->current, get_u16(bc + pos + 1));
            break;
        case OP_put_loc:
        case OP_put_loc_check_init:
            tdz_set(t->current, get_u16(bc + pos + 1));
            break;
        case OP_get_loc_check:
        case OP_put_loc_check:
            idx = get_u16(bc + pos + 1);
            if (rewrite && tdz_is_set(t->current, idx) &&
                idx != fd->this_var_idx) {
                bc[pos] = (op == OP_get_loc_check) ? OP_get_loc : OP_put_loc;
            }
            /* past the instruction (it threw otherwise), the variable is
               initialized */
            tdz_set(t->current, idx);
            break;
        case OP_if_false:
        case OP_if_true:
        case OP_catch:
        case OP_gosub:
            tdz_reach(t, get_u32(bc + pos + 1));
            break;
        case OP_goto:
            tdz_reach(t, get_u32(bc + pos + 1));
            reachable = FALSE;
            break;
        case OP_with_get_var:
        case OP_with_put_var:
        case OP_with_delete_var:
        case OP_with_make_ref:
        case OP_with_get_ref:
            tdz_reach(t, get_u32(bc + pos + 5));
            break;
        case OP_return:
        case OP_return_undef:
        case OP_return_async:
        case OP_throw:
        case OP_throw_error:
        case OP_ret:
            reachable = FALSE;
            break;
        default:
            break;
        }
    }
}

/* Engine change AO: removes the dead zone marks (OP_set_loc_uninitialized)
   that no instruction can see, after the checks were replaced (step 3
   above). Returns -1 only when out of memory. */
static int tdz_remove_useless_marks(JSContext *ctx, JSFunctionDef *fd)
{
    uint8_t *bc = fd->byte_code.buf;
    int size = fd->byte_code.size;
    uint8_t *useless;
    DynBuf out;
    int pos, op, len, idx, removed;

    useless = js_mallocz(ctx, fd->var_count);
    if (!useless)
        return -1;

    /* every variable not captured is a candidate (a closure reads it with a
       check; 'this' of a derived class constructor keeps its own) */
    for(idx = 0; idx < fd->var_count; idx++)
        useless[idx] = !fd->vars[idx].is_captured && idx != fd->this_var_idx;

    /* any access but its mark, a plain read and a plain write may see the
       mark: a check left (also in the code the scan did not reach), a
       reference object, a closing */
    for(pos = 0; pos < size; pos += len) {
        op = bc[pos];
        len = opcode_info[op].size;

        if (opcode_info[op].fmt == OP_FMT_loc) {
            BOOL is_plain = (op == OP_get_loc || op == OP_put_loc ||
                             op == OP_set_loc || op == OP_set_loc_uninitialized);
            if (!is_plain)
                useless[get_u16(bc + pos + 1)] = 0;
        } else if (op == OP_make_loc_ref) {
            useless[get_u16(bc + pos + 5)] = 0;
        }
    }

    /* the code again, without the useless marks; a label moves with the
       code (its position after it, as resolve_variables() sets it) */
    js_dbuf_bytecode_init(ctx, &out);
    removed = 0;

    for(pos = 0; pos < size; pos += len) {
        op = bc[pos];
        len = opcode_info[op].size;

        if (op == OP_set_loc_uninitialized && useless[get_u16(bc + pos + 1)]) {
            removed++;
            continue;
        }
        dbuf_put(&out, bc + pos, len);
        if (op == OP_label)
            fd->label_slots[get_u32(bc + pos + 1)].pos2 = out.size;
    }
    js_free(ctx, useless);

    /* out of memory: the labels may have moved, the function cannot be used */
    if (dbuf_error(&out)) {
        dbuf_free(&out);
        return -1;
    }

    /* nothing removed: the code stays (the labels kept their positions) */
    if (removed == 0) {
        dbuf_free(&out);
        return 0;
    }
    dbuf_free(&fd->byte_code);
    fd->byte_code = out;
    return 0;
}

/* qjsx: runs after resolve_variables() and before resolve_labels(), on
   the bytecode between the two. Returns -1 only when out of memory. */
int remove_useless_tdz_checks(JSContext *ctx, JSFunctionDef *fd)
{
    TdzState t;
    size_t label_words;
    int scan, ret = -1;

    /* nothing to do, or out of reach of the analysis: the checks stay */
    if (fd->var_count == 0 || fd->has_eval_call)
        return 0;
    t.fd = fd;
    t.words = (fd->var_count + 31) / 32;
    label_words = (size_t)fd->label_count * t.words;
    if (label_words > TDZ_MAX_STATE_WORDS)
        return 0;

    t.labels = js_mallocz(ctx, max_int(1, (int)label_words) * sizeof(uint32_t));
    t.visited = js_mallocz(ctx, max_int(1, fd->label_count));
    t.current = js_mallocz(ctx, t.words * sizeof(uint32_t));
    if (!t.labels || !t.visited || !t.current)
        goto done;

    /* 1. scan until the states of the labels no longer change */
    for(scan = 0; scan < TDZ_MAX_SCANS; scan++) {
        tdz_scan(&t, FALSE);
        if (!t.changed)
            break;
    }

    /* 2. a fixed point: a last scan replaces the useless checks (the states
       it reads are the final ones), then 3. the dead zone marks nothing can
       read are removed */
    if (scan < TDZ_MAX_SCANS) {
        tdz_scan(&t, TRUE);
        if (tdz_remove_useless_marks(ctx, fd))
            goto done;
    }
    ret = 0;

 done:
    js_free(ctx, t.labels);
    js_free(ctx, t.visited);
    js_free(ctx, t.current);
    return ret;
}
