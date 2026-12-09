/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Zip archives with stored (uncompressed) entries, the format of .qjspkg
// packages: the ESP can then use the entries in place, without copying.
// Names are UTF-8; dates are fixed (1980-01-01) so that the same content
// gives the same archive.
import { crc32 } from "sys/crypto";
import { concatBytes, encodeText } from "qjsx:util";

// ### Constants ###############################################################

const SIGNATURE_LOCAL = 0x04034b50;     // starts a local header
const SIGNATURE_CENTRAL = 0x02014b50;   // starts a central directory record
const SIGNATURE_END = 0x06054b50;       // starts the end record
const VERSION = 20;                     // 2.0: enough for stored entries
const FLAG_UTF8_NAMES = 0x0800;         // the names are UTF-8
const METHOD_STORED = 0;                // no compression
const DOS_TIME = 0;                     // 00:00:00
const DOS_DATE = (0 << 9) | (1 << 5) | 1;   // 1980-01-01
const LOCAL_HEADER_SIZE = 30;           // bytes of a local header, before its name
const CENTRAL_HEADER_SIZE = 46;         // bytes of a central directory record, before its name
const END_SIZE = 22;                    // bytes of the end record (without comment)

// #############################################################################

/**
 * The bytes of a zip archive holding 'entries', stored without compression.
 * entries: [{ name: string, data: Uint8Array, align?: number }] -> Uint8Array
 */
export function writeZip(entries) {
    // the entries one after the other, and their records for the central
    // directory
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
        // its name, its data and their CRC
        const name = encodeText(entry.name);
        const data = entry.data;
        const crc = crc32(data);

        // 'align': the data starts at a multiple of that many bytes in the
        // archive (zero bytes in the extra field of the local header, as
        // Android's zipalign does), for data used where the archive lies
        const dataStart = offset + LOCAL_HEADER_SIZE + name.length;
        let padding = 0;

        if (entry.align !== undefined) {
            // the bytes up to the next multiple of 'align' (none when already on one)
            const past = dataStart % entry.align;
            padding = (entry.align - past) % entry.align;
        }

        // local header, followed by the name and the padding
        const local = new Uint8Array(LOCAL_HEADER_SIZE + name.length + padding);
        const localView = new DataView(local.buffer);
        localView.setUint32(0, SIGNATURE_LOCAL, true);
        localView.setUint16(4, VERSION, true);
        localView.setUint16(6, FLAG_UTF8_NAMES, true);
        localView.setUint16(8, METHOD_STORED, true);
        localView.setUint16(10, DOS_TIME, true);
        localView.setUint16(12, DOS_DATE, true);
        localView.setUint32(14, crc, true);
        localView.setUint32(18, data.length, true);   // compressed size
        localView.setUint32(22, data.length, true);   // uncompressed size
        localView.setUint16(26, name.length, true);
        localView.setUint16(28, padding, true);       // extra field length
        local.set(name, LOCAL_HEADER_SIZE);

        // its record of the central directory, followed by the name
        const central = new Uint8Array(CENTRAL_HEADER_SIZE + name.length);
        const centralView = new DataView(central.buffer);
        centralView.setUint32(0, SIGNATURE_CENTRAL, true);
        centralView.setUint16(4, VERSION, true);      // made by
        centralView.setUint16(6, VERSION, true);      // needed to extract
        centralView.setUint16(8, FLAG_UTF8_NAMES, true);
        centralView.setUint16(10, METHOD_STORED, true);
        centralView.setUint16(12, DOS_TIME, true);
        centralView.setUint16(14, DOS_DATE, true);
        centralView.setUint32(16, crc, true);
        centralView.setUint32(20, data.length, true);
        centralView.setUint32(24, data.length, true);
        centralView.setUint16(28, name.length, true);
        centralView.setUint32(42, offset, true);      // offset of the local header
        central.set(name, CENTRAL_HEADER_SIZE);

        // the entry goes in the archive, its record in the directory
        localParts.push(local, data);
        centralParts.push(central);
        offset += local.length + data.length;
    }

    // end record: where the central directory starts and how many entries it holds
    const centralDirectory = concatBytes(centralParts);
    const end = new Uint8Array(END_SIZE);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, SIGNATURE_END, true);
    endView.setUint16(8, entries.length, true);       // entries on this disk
    endView.setUint16(10, entries.length, true);      // entries in total
    endView.setUint32(12, centralDirectory.length, true);
    endView.setUint32(16, offset, true);              // offset of the central directory

    // entries, then the central directory, then the end record
    return concatBytes([...localParts, centralDirectory, end]);
}

/**
 * The entries of a zip archive. Stored entries only.
 * Uint8Array -> Map(name -> Uint8Array view).
 */
export function readZip(bytes) {
    // the numbers of the archive are read through a DataView, little endian
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // find the end record, searching back from the end (a comment may follow it)
    let end = bytes.length - END_SIZE;
    while (end >= 0 && view.getUint32(end, true) !== SIGNATURE_END) {
        end--;
    }

    // none: not a zip archive
    if (end < 0) {
        throw new Error("not a zip archive");
    }

    // it gives the number of entries and where the central directory starts
    const count = view.getUint16(end + 10, true);
    let position = view.getUint32(end + 16, true);
    const decoder = new TextDecoder();
    const entries = new Map();

    for (let i = 0; i < count; i++) {
        // a record cut by the end of the file
        if (position + CENTRAL_HEADER_SIZE > bytes.length) {
            throw new Error("the archive is truncated");
        }

        // a record of the central directory starts with its signature
        if (view.getUint32(position, true) !== SIGNATURE_CENTRAL) {
            throw new Error("invalid central directory");
        }

        // read it: the entry must be stored, not compressed
        const method = view.getUint16(position + 10, true);
        const size = view.getUint32(position + 20, true);
        const nameLength = view.getUint16(position + 28, true);
        const extraLength = view.getUint16(position + 30, true);
        const commentLength = view.getUint16(position + 32, true);
        const localOffset = view.getUint32(position + 42, true);
        const nameStart = position + CENTRAL_HEADER_SIZE;
        const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
        if (method !== METHOD_STORED) {
            throw new Error(`${name}: compressed entries are not supported`);
        }

        // a local header cut by the end of the file
        if (localOffset + LOCAL_HEADER_SIZE > bytes.length) {
            throw new Error("the archive is truncated");
        }

        // the data follows the local header, whose name and extra field
        // lengths may differ from the central record's
        const localNameLength = view.getUint16(localOffset + 26, true);
        const localExtraLength = view.getUint16(localOffset + 28, true);
        const dataOffset = localOffset + LOCAL_HEADER_SIZE + localNameLength + localExtraLength;
        const dataEnd = dataOffset + size;

        // data cut by the end of the file
        if (dataEnd > bytes.length) {
            throw new Error(`${name}: the archive is truncated`);
        }

        // the entry: a view on the bytes of the archive, not a copy
        entries.set(name, bytes.subarray(dataOffset, dataEnd));

        // next record
        position += CENTRAL_HEADER_SIZE + nameLength + extraLength + commentLength;
    }

    return entries;
}
