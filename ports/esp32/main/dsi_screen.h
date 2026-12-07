/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// What the boards whose display is on MIPI-DSI (the ESP32-P4 boards: the
// M5Stack Tab5, the Waveshare P4 kit) share for board_screen.h: the flush of
// the areas drawn and the number of images, over hal_dsi.h. Each board keeps
// its Screen and calls these from its board_screen.cpp.
#pragma once

#include <stdio.h>

#include "board_screen.h"
#include "hal_dsi.h"

namespace dsiscreen {

// The most areas flushed at once (stdlib/display sends at most a few).
const int MOST_AREAS = 8;

/**
 * Makes the areas drawn visible (hal::dsi::present: with two images, one
 * wait for the start of a frame), then points 'screen' at the image to draw
 * into next. Areas beyond MOST_AREAS are flushed in a second go.
 */
inline void flush(board::Screen *screen, const board::ScreenArea *areas, int count) {
    for (int first = 0; first < count; first += MOST_AREAS) {
        // the areas as the hal takes them
        hal::dsi::Area converted[MOST_AREAS];
        int taken = count - first < MOST_AREAS ? count - first : MOST_AREAS;
        for (int i = 0; i < taken; i++) {
            const board::ScreenArea *area = &areas[first + i];
            converted[i] = hal::dsi::Area{ area->x, area->y, area->width, area->height };
        }

        hal::dsi::present(converted, taken);
    }

    screen->pixels = hal::dsi::drawImage();
}

// Sets up the board's controller again, the link just opened again: its
// reset and its set-up (as at power on). False after printing why.
typedef bool StartController();

/**
 * Starts the video again with 'count' images (1 or 2) when it has another
 * number; refused (no memory): back to one image, false. 'screen' then
 * points at the image to draw into (nullptr: the display is lost, printed).
 *
 * The whole link is started again as at power on ('settings', then
 * 'startController'), about 300 ms with the screen black: stopping the video
 * alone cuts it in the middle of a frame (esp_lcd stops its DMA and the DSI
 * bridge where they are), and the panel then showed every later image
 * shifted by some pixels (2026-12-07, an "underrun" printed by esp_lcd at
 * the start of each program of the Tab5).
 */
inline bool setImages(board::Screen *screen, const hal::dsi::Settings *settings, StartController *startController, int count) {
    // already so
    if (hal::dsi::imageCount() == count) {
        return true;
    }

    // the link closed, opened again (the DSI peripheral reset), the
    // controller reset and set up
    hal::dsi::close();
    bool isOpen = hal::dsi::open(settings) && startController();

    // the video; with two refused, one again
    bool isStarted = isOpen && hal::dsi::startVideo(count);
    if (isOpen && !isStarted && count != 1) {
        hal::dsi::startVideo(1);
    }

    screen->pixels = hal::dsi::drawImage();
    if (screen->pixels == nullptr) {
        printf("qjsx: screen: the display could not be started again\n");
    }

    return isStarted;
}

} // namespace dsiscreen
