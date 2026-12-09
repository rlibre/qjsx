/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A small HTTP + WebSocket server (RFC 6455) on top of the "net" module, for
// the CDP server of the debugger (qjsx:cdp): a debugger such as VS Code's
// js-debug asks for /json/version or /json/list over HTTP, then opens a
// WebSocket and speaks JSON messages on it.
//
//   const server = startServer({
//       host: "127.0.0.1",
//       port: 9339,
//       routes: path => {
//           return path === "/json/version" ? { Browser: "qjsx" } : undefined;
//       },
//       acceptsSocket: path => {
//           return path === "/qjsx";
//       },
//       onSocket: socket => {
//           socket.onMessage(text => {
//               socket.send(text);   // echo
//           });
//       },
//   });
//
// Only what a debugger needs: GET requests answered with JSON, text messages
// (fragmented or not), ping / pong, close. No extensions, no TLS. connect()
// is the client side, for the tests.
import { listen, connect as netConnect } from "sys/net";
import { sha1, randomBytes } from "sys/crypto";
import { concatBytes } from "qjsx:util";

// ### Constants ###############################################################

// Added to the key of the client to make Sec-WebSocket-Accept (RFC 6455 1.3).
const HANDSHAKE_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// Frame opcodes (RFC 6455 5.2).
export const OPCODE = { CONTINUATION: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

const MAX_REQUEST_HEAD = 16 * 1024;        // bytes of the largest HTTP request head accepted
const MAX_MESSAGE = 64 * 1024 * 1024;      // bytes of the largest frame accepted

const LINE_END = "\r\n";                   // ends a line of an HTTP head
const HEAD_END = "\r\n\r\n";               // ends an HTTP head (a blank line)

const encoder = new TextEncoder();         // text -> UTF-8 bytes
const decoder = new TextDecoder();         // UTF-8 bytes -> text

// #############################################################################

// ### Handshake ###############################################################

/**
 * Sec-WebSocket-Accept of a Sec-WebSocket-Key: base64(SHA-1(key + GUID)).
 */
export function acceptKey(key) {
    return sha1(key + HANDSHAKE_GUID).toBase64();
}

/**
 * The head of an HTTP request (text up to the blank line):
 * { method, path, headers: Map(lower-case name -> value) }, or null if malformed.
 */
export function parseRequestHead(text) {
    // the request line: method, path, version
    const lines = text.split(LINE_END);
    const requestLine = /^([A-Z]+) (\S+) HTTP\/1\.[01]$/.exec(lines[0]);
    if (requestLine === null) {
        return null;
    }

    // the headers, "name: value"
    const headers = new Map();

    for (const line of lines.slice(1)) {
        // a line without a name: skipped
        const colon = line.indexOf(":");
        if (colon <= 0) {
            continue;
        }

        const name = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        headers.set(name, value);
    }

    return { method: requestLine[1], path: requestLine[2], headers };
}

// ### Frames ##################################################################

/**
 * One frame, FIN set: header, then the payload, masked with 'mask' (4 bytes)
 * when given (a client must mask, a server must not).
 */
export function encodeFrame(opcode, payload, mask) {
    // the length on 7 bits, or 126 + 16 bits, or 127 + 64 bits
    const length = payload.length;
    let extended = 8;
    if (length < 126) {
        extended = 0;
    } else if (length < 0x10000) {
        extended = 2;
    }

    const maskSize = mask === undefined ? 0 : 4;
    const frame = new Uint8Array(2 + extended + maskSize + length);

    // header: FIN and the opcode, then the MASK bit and the length
    frame[0] = 0x80 | opcode;
    const maskBit = mask === undefined ? 0 : 0x80;
    if (extended === 0) {
        frame[1] = maskBit | length;
    } else if (extended === 2) {
        frame[1] = maskBit | 126;
        frame[2] = length >> 8;
        frame[3] = length & 0xff;
    } else {
        frame[1] = maskBit | 127;
        const view = new DataView(frame.buffer);
        view.setUint32(2, Math.floor(length / 0x100000000));
        view.setUint32(6, length >>> 0);
    }

    // the payload as it is, without mask
    const payloadStart = 2 + extended + maskSize;
    if (mask === undefined) {
        frame.set(payload, payloadStart);
        return frame;
    }

    // else the mask, then the payload masked by it
    frame.set(mask, 2 + extended);

    for (let i = 0; i < length; i++) {
        frame[payloadStart + i] = payload[i] ^ mask[i % 4];
    }

    return frame;
}

/**
 * Cuts a stream of bytes into frames: feed() the bytes as they come, it
 * returns the frames they complete. Throws on a frame larger than MAX_MESSAGE.
 */
export class FrameParser {
    /**
     * A parser with nothing received yet.
     */
    constructor() {
        this.pending = new Uint8Array(0);   // start of a frame not complete yet
    }

    /**
     * Gives received bytes; returns the frames they complete, in order:
     * [{ fin, opcode, payload }] (the payload unmasked). The end of an
     * incomplete frame is kept for the next call.
     */
    feed(bytes) {
        // append to what is left of the previous calls
        const joined = new Uint8Array(this.pending.length + bytes.length);
        joined.set(this.pending);
        joined.set(bytes, this.pending.length);

        // take every complete frame
        const frames = [];
        let position = 0;

        for (;;) {
            // the rest is not a whole frame: wait for more bytes
            const frame = readFrame(joined, position);
            if (frame === null) {
                break;
            }

            position = frame.end;
            frames.push({ fin: frame.fin, opcode: frame.opcode, payload: frame.payload });
        }

        // keep the start of the next frame
        this.pending = joined.slice(position);
        return frames;
    }
}

/**
 * The frame starting at 'start' of 'bytes', or null if it is not complete:
 * { fin, opcode, payload, end }.
 */
function readFrame(bytes, start) {
    // not even its first two bytes yet
    if (bytes.length - start < 2) {
        return null;
    }

    // first two bytes: FIN, opcode, MASK, length on 7 bits
    const fin = (bytes[start] & 0x80) !== 0;
    const opcode = bytes[start] & 0x0f;
    const masked = (bytes[start + 1] & 0x80) !== 0;
    let length = bytes[start + 1] & 0x7f;
    let position = start + 2;

    // the extended length, when its bytes are there
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (length === 126) {
        if (bytes.length - position < 2) {
            return null;
        }

        length = view.getUint16(position);
        position += 2;
    } else if (length === 127) {
        if (bytes.length - position < 8) {
            return null;
        }

        length = view.getUint32(position) * 0x100000000 + view.getUint32(position + 4);
        position += 8;
    }

    // a frame too large is refused before it is received
    if (length > MAX_MESSAGE) {
        throw new Error(`websocket: frame of ${length} bytes, too large`);
    }

    // the mask, then the payload, when they are all there
    const maskSize = masked ? 4 : 0;
    if (bytes.length - position < maskSize + length) {
        return null;
    }

    const mask = bytes.slice(position, position + maskSize);
    position += maskSize;
    const payload = bytes.slice(position, position + length);

    // the payload unmasked
    if (masked) {
        for (let i = 0; i < length; i++) {
            payload[i] ^= mask[i % 4];
        }
    }

    return { fin, opcode, payload, end: position + length };
}

// ### Connections #############################################################

/**
 * One WebSocket over a net connection, either side ('masking': true on the
 * client side, which masks what it sends).
 *   socket.onMessage(text => { ... })   a whole text message (fragments joined)
 *   socket.onClose(() => { ... })
 *   socket.send(text)
 *   socket.close()
 */
export class WebSocket {
    /**
     * Takes the connection over (its data and close handlers).
     */
    constructor(connection, { masking = false } = {}) {
        this.connection = connection;       // the net connection
        this.masking = masking;             // true: the frames sent are masked (client side)
        this.messageHandler = undefined;    // onMessage()'s handler; undefined: none yet
        this.closeHandler = undefined;      // onClose()'s handler; undefined: none
        this.waiting = [];                  // messages received before onMessage(), in order
        this.fragments = [];                // payloads of a message not finished yet
        this.closed = false;                // true once the connection closed
        this.broken = false;                // a write failed: closing, nothing more is sent
        this.parser = new FrameParser();    // the bytes received, cut into frames

        connection.onData(bytes => {
            this.onData(bytes);
        });

        connection.onClose(() => {
            this.onConnectionClosed();
        });
    }

    /**
     * Sets the handler of the messages; it gets at once those that came
     * before (a server may send right after the handshake, in the same
     * packet as its answer).
     */
    onMessage(handler) {
        // the handler, then the messages that waited for it
        this.messageHandler = handler;
        const waiting = this.waiting;
        this.waiting = [];

        for (const text of waiting) {
            handler(text);
        }
    }

    /**
     * Sets the handler called once when the connection closes.
     */
    onClose(handler) {
        this.closeHandler = handler;
    }

    /**
     * Sends a text message.
     */
    send(text) {
        this.sendFrame(OPCODE.TEXT, encoder.encode(text));
    }

    /**
     * Sends a close frame, then closes the connection.
     */
    close() {
        // closed already: nothing to send
        if (this.closed) {
            return;
        }

        this.sendFrame(OPCODE.CLOSE, new Uint8Array(0));
        this.connection.close();
    }

    /**
     * Sends a frame. A write that fails means the peer is gone (a page
     * reloaded resets its connection): the connection is closed, nothing more
     * is sent, and the close handler is called as for any close, when the
     * connection reports it. So sending never throws.
     */
    sendFrame(opcode, payload) {
        // closed, broken, or the connection gone: nothing is sent
        const cannotSend = this.closed || this.broken || !this.connection.isOpen();
        if (cannotSend) {
            return;
        }

        // write the frame; a failure closes the connection
        const mask = this.masking ? randomBytes(4) : undefined;
        try {
            this.connection.write(encodeFrame(opcode, payload, mask));
        } catch {
            this.broken = true;
            this.connection.close();
        }
    }

    /**
     * Bytes received on the connection.
     */
    onData(bytes) {
        // cut into frames; a frame too large: the peer is not a debugger we
        // can serve
        let frames;
        try {
            frames = this.parser.feed(bytes);
        } catch {
            this.connection.close();
            return;
        }

        // each frame to its handler, outside the try: an exception of a
        // handler is a bug, it goes to the loop like any other
        for (const frame of frames) {
            this.onFrame(frame);
        }
    }

    /**
     * One frame: a piece of a message, or a control frame.
     */
    onFrame({ fin, opcode, payload }) {
        switch (opcode) {
            case OPCODE.TEXT:
            case OPCODE.BINARY:
            case OPCODE.CONTINUATION: {
                // a piece of a message; the last one gives the whole message,
                // to the handler or kept until there is one
                this.fragments.push(payload);
                if (fin) {
                    const text = decoder.decode(concatBytes(this.fragments));
                    this.fragments = [];
                    if (this.messageHandler !== undefined) {
                        this.messageHandler(text);
                    } else {
                        this.waiting.push(text);
                    }
                }

                break;
            }
            case OPCODE.PING: {
                // answered by a pong with the same payload
                this.sendFrame(OPCODE.PONG, payload);
                break;
            }
            case OPCODE.CLOSE: {
                // answer the close, then end the connection
                this.sendFrame(OPCODE.CLOSE, payload.slice(0, 2));
                this.connection.close();
                break;
            }
            default: {
                // PONG, and opcodes this server does not know: ignored
                break;
            }
        }
    }

    /**
     * The connection closed: the close handler is called, once.
     */
    onConnectionClosed() {
        // told already
        if (this.closed) {
            return;
        }

        this.closed = true;
        this.closeHandler?.();
    }
}

// ### Server ##################################################################

/**
 * Starts the server. Throws if it cannot listen.
 *   host, port      where to listen (port 0: any free port, see server.port())
 *   routes(path)    the JSON answer of a GET request, undefined: 404
 *   pages(path)     optional: { contentType, body } of a GET request that is
 *                   not JSON (the page of the digital twin), undefined: routes;
 *                   body is a string or a Uint8Array
 *   acceptsSocket(path)  true if a WebSocket may open on this path
 *   onSocket(socket)     a WebSocket opened
 *   protocols       optional: the subprotocols the server speaks; the first
 *                   one the client asks for (Sec-WebSocket-Protocol) is
 *                   answered, as a browser refuses a socket whose protocol
 *                   is not (x4js asks for "messaging")
 * Returns { port(), close() }.
 */
export function startServer({ host = "127.0.0.1", port, routes, pages = noPage, acceptsSocket, onSocket, protocols = [] }) {
    // what each connection gets
    const handlers = { routes, pages, acceptsSocket, onSocket, protocols };

    // listen; each connection is served on its own
    const server = listen({ host, port }, connection => {
        serveConnection(connection, handlers);
    });

    // what the caller may do with it
    return {
        port: () => {
            return server.port();
        },
        close: () => {
            return server.close();
        },
    };
}

/**
 * The 'pages' of a server that serves no page: every GET goes to 'routes'.
 */
function noPage() {
    return undefined;
}

/**
 * One connection: reads the head of the HTTP request, then answers it with
 * JSON or upgrades it to a WebSocket.
 */
function serveConnection(connection, handlers) {
    let received = "";       // the head received so far
    let answered = false;    // true once the request is answered

    connection.onData(bytes => {
        // answered: what follows is not ours (a WebSocket took it, or closing)
        if (answered) {
            return;
        }

        // wait for the whole head (a debugger sends GET requests: no body);
        // a head too large is not a debugger's: the connection is closed
        received += decoder.decode(bytes);
        const headEnd = received.indexOf(HEAD_END);
        if (headEnd < 0) {
            if (received.length > MAX_REQUEST_HEAD) {
                answered = true;
                connection.close();
            }

            return;
        }

        // answer it, once
        answered = true;
        const request = parseRequestHead(received.slice(0, headEnd));
        answerRequest(connection, request, handlers);
    });

    // nothing to do at the close: the answer closes the connection itself
    connection.onClose(() => {});
}

/**
 * The first subprotocol that 'asked' (the value of Sec-WebSocket-Protocol,
 * names separated by ',') names and that the server speaks; undefined: none.
 */
function chosenProtocol(asked, protocols) {
    for (const name of (asked ?? "").split(",")) {
        // one the server speaks: the first one wins
        const trimmed = name.trim();
        if (protocols.includes(trimmed)) {
            return trimmed;
        }
    }

    // none
    return undefined;
}

/**
 * Answers one HTTP request: a WebSocket upgrade, a page, a JSON route, or an
 * error.
 */
function answerRequest(connection, request, { routes, pages, acceptsSocket, onSocket, protocols }) {
    // a request too malformed to read
    const isBadRequest = request === null || request.method !== "GET";
    if (isBadRequest) {
        writeResponse(connection, "400 Bad Request", "text/plain", "bad request\n");
        return;
    }

    // a WebSocket: the handshake, then the socket takes the connection over
    const isUpgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket";
    if (isUpgrade) {
        const key = request.headers.get("sec-websocket-key");
        const isRefused = key === undefined || !acceptsSocket(request.path);
        if (isRefused) {
            writeResponse(connection, "404 Not Found", "text/plain", "no debugger here\n");
            return;
        }

        // the subprotocol: the first one asked that the server speaks
        const protocol = chosenProtocol(request.headers.get("sec-websocket-protocol"), protocols);

        // the answer of the handshake
        const head = [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${acceptKey(key)}`,
        ];

        if (protocol !== undefined) {
            head.push(`Sec-WebSocket-Protocol: ${protocol}`);
        }

        // the blank line that ends the head
        head.push("", "");
        connection.write(head.join(LINE_END));
        onSocket(new WebSocket(connection));
        return;
    }

    // a page
    const path = request.path.split("?")[0];
    const page = pages(path);
    if (page !== undefined) {
        writeResponse(connection, "200 OK", page.contentType, page.body);
        return;
    }

    // a JSON route, or nothing
    const answer = routes(path);
    if (answer === undefined) {
        writeResponse(connection, "404 Not Found", "text/plain", "not found\n");
        return;
    }

    writeResponse(connection, "200 OK", "application/json; charset=UTF-8", JSON.stringify(answer, null, 2));
}

/**
 * Writes a whole HTTP response, then closes the connection. 'body': a string
 * (sent as UTF-8) or a Uint8Array (sent as is).
 */
function writeResponse(connection, status, contentType, body) {
    const bodyBytes = typeof body === "string" ? encoder.encode(body) : body;

    // the head, ended by a blank line
    const head = [
        `HTTP/1.1 ${status}`,
        `Content-Type: ${contentType}`,
        `Content-Length: ${bodyBytes.length}`,
        "Connection: close",
        "",
        "",
    ];

    // then the body, and the end
    connection.write(head.join(LINE_END));
    connection.write(bodyBytes);
    connection.close();
}

// ### Client (tests) ##########################################################

/**
 * Opens a WebSocket to ws://host:port/path; resolves with a WebSocket (that
 * masks its frames), rejects if the server refuses the upgrade. 'protocol':
 * optional subprotocol asked for; as a browser, refused if the server does
 * not answer it.
 */
export async function connect({ host = "127.0.0.1", port, path, protocol }) {
    // the connection, and a random key of 16 bytes in base64 (RFC 6455 4.1)
    const connection = await netConnect({ host, port });
    const key = randomBytes(16).toBase64();

    return new Promise((resolve, reject) => {
        let received = new Uint8Array(0);

        connection.onData(bytes => {
            // wait for the end of the head of the answer
            received = concatBytes([received, bytes]);
            const text = decoder.decode(received);
            const headEnd = text.indexOf(HEAD_END);
            if (headEnd < 0) {
                return;
            }

            // the answer must accept our key, and our subprotocol if any
            const head = text.slice(0, headEnd);
            const keyAccepted = head.startsWith("HTTP/1.1 101") && head.includes(`Sec-WebSocket-Accept: ${acceptKey(key)}`);
            const protocolAccepted = protocol === undefined || head.includes(`Sec-WebSocket-Protocol: ${protocol}`);
            if (!keyAccepted || !protocolAccepted) {
                const statusLine = head.split(LINE_END)[0];
                connection.close();
                reject(new Error(`websocket: upgrade refused: ${statusLine}`));
                return;
            }

            // the socket takes the connection over, with the bytes after the
            // head (counted in UTF-8 bytes, not in characters)
            const socket = new WebSocket(connection, { masking: true });
            const headBytes = encoder.encode(text.slice(0, headEnd + HEAD_END.length)).length;
            const rest = received.slice(headBytes);
            if (rest.length > 0) {
                socket.onData(rest);
            }

            resolve(socket);
        });

        // the upgrade request
        const request = [
            `GET ${path} HTTP/1.1`,
            `Host: ${host}:${port}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Key: ${key}`,
            "Sec-WebSocket-Version: 13",
        ];

        if (protocol !== undefined) {
            request.push(`Sec-WebSocket-Protocol: ${protocol}`);
        }

        // the blank line that ends the head
        request.push("", "");
        connection.write(request.join(LINE_END));
    });
}
