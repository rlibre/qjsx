/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A display on a MIPI-DSI link (2026-11-18, first for the M5Stack Tab5): the
// link to the panel's controller and the video stream that refreshes it.
// Two channels on the same link:
//   - commands (DCS / DBI): the set-up of the controller, by its driver
//     (common/drivers, e.g. ili9881c);
//   - video (DPI): the chip sends one image held in memory to the panel,
//     again and again, by DMA. The program draws into that image (16 bits
//     a pixel, 5 of red, 6 of green, 5 of blue, in the chip's own byte
//     order) and flushes what it wrote, so that the DMA sees it.
// One display per chip. The port implements it (ESP32-P4:
// ports/esp32/main/hal_dsi_esp32.cpp); a chip without DSI does not.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace hal {
namespace dsi {

// The link and the video timings of a panel (from its board: the timings
// are those of its glass).
struct Settings {
    int lanes;                     // data lanes, 1 or 2
    int laneMbps;                  // bit rate of a lane, Mb/s
    int pixelClockMhz;             // pixel clock of the video stream, MHz
    int width;                     // pixels of a row, as the panel scans them
    int height;                    // rows
    int hsyncPulse;                // horizontal sync, pixel clocks
    int hsyncBackPorch;
    int hsyncFrontPorch;
    int vsyncPulse;                // vertical sync, rows
    int vsyncBackPorch;
    int vsyncFrontPorch;
    int phyLdoChannel;             // the chip's regulator that powers the DSI PHY; -1: none
    int phyLdoMv;                  // its voltage, mV
};

/**
 * Opens the link (powers its PHY, starts the bus) and its command channel;
 * the video does not run yet. False if the chip refuses (printed).
 */
bool open(const Settings *settings);

/**
 * Closes the link: the video stopped and its images freed, the command
 * channel and the bus deleted (the regulator of the PHY stays on). open()
 * then starts it again as at power on: the DSI peripheral of the chip is
 * reset when its bus is made.
 */
void close();

/**
 * Sends a command of the controller with its 'size' parameter bytes (DCS,
 * in low power mode). False if it could not be sent.
 */
bool command(uint8_t command, const uint8_t *data, size_t size);

// A rectangle of the image, in its pixels (as the panel scans it).
struct Area {
    int x;                         // first column
    int y;                         // first row
    int width;                     // columns
    int height;                    // rows
};

/**
 * Starts the video stream from 'images' images in memory (1 or 2; width x
 * height pixels of 16 bits, row by row, black at first) (2026-12-07,
 * stdlib/display option 'buffers': with two, the image shown is never the
 * one being drawn, no tearing; one more image of PSRAM). A video already
 * running is stopped first and its images freed: stopped so, in the middle
 * of a frame, it leaves the panel showing every later image shifted (see
 * dsiscreen::setImages, which closes the whole link instead). False if the
 * chip refuses (printed): no video then.
 */
bool startVideo(int images);

/** The number of images of the video (0: not started). */
int imageCount();

/**
 * The image to draw into: the only one, or with two the one not shown.
 */
uint16_t *drawImage();

/**
 * Makes the 'count' areas just drawn into drawImage() visible:
 *   - one image: what the CPU wrote is written back from the cache for the
 *     DMA (the panel may show a row half old, half new: tearing);
 *   - two images: the image drawn is written back and shown from the next
 *     frame of the video, whose start is waited for (at most one frame,
 *     about 16 ms); then the areas are copied into the other image, which
 *     becomes the image to draw into (both stay the same outside the next
 *     areas). One wait for all the areas.
 * Called by one task at a time (the render task of sys/draw).
 */
void present(const Area *areas, int count);

} // namespace dsi
} // namespace hal
