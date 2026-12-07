/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A display on MIPI-DSI on the ESP32-P4 (hal_dsi.h), with the esp_lcd
// component of ESP-IDF: a DSI bus, a DBI channel for the commands of the
// controller, a DPI panel for the video (one or two frame buffers in PSRAM,
// which esp_lcd allocates and the DMA reads again and again). The controller
// itself is set up by its driver (common/drivers), through command().
// Compiled only for the chips with DSI (main/CMakeLists.txt).
//
// Two images (2026-12-07, read in ESP-IDF 6.1 esp_lcd/dsi): with num_fbs 2,
// esp_lcd_panel_draw_bitmap() given a pointer INTO one of the frame buffers
// copies nothing: it writes the rows back from the cache and makes that
// buffer the one the DMA takes when it starts its next frame (the DMA
// restarts at the end of each frame, from the buffer chosen then). Its
// on_frame_buf_complete event (an interrupt, the callback in IRAM) comes at
// each such restart: once it came after the choice, the other buffer is no
// longer read and may be drawn into.
#include "hal_dsi.h"

#include <stdio.h>
#include <string.h>

#include "esp_attr.h"
#include "esp_cache.h"
#include "esp_lcd_mipi_dsi.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_ldo_regulator.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

namespace {

esp_ldo_channel_handle_t phyPower = nullptr;    // the regulator of the PHY, kept for good
esp_lcd_dsi_bus_handle_t bus = nullptr;         // the DSI link
esp_lcd_panel_io_handle_t commands = nullptr;   // its DBI channel
esp_lcd_panel_handle_t video = nullptr;         // its DPI channel, once started
hal::dsi::Settings opened = {};                 // the settings given to open()
uint16_t *images[2] = {};                       // the frame buffers of esp_lcd (images[1]: with two only)
int imagesUsed = 0;                             // how many (0: no video)
int drawn = 0;                                  // the index of the image to draw into
SemaphoreHandle_t frameStarted = nullptr;       // given at each start of a frame of the video (two images)

// The longest wait for the video to start a frame: a few frames of a slow
// panel (a frame of 60 Hz is about 17 ms).
const TickType_t FRAME_WAIT = pdMS_TO_TICKS(100);

/**
 * Interrupt (IRAM): the DMA of the video restarted, from the image chosen
 * last. Wakes present().
 */
bool IRAM_ATTR onFrameStarted(esp_lcd_panel_handle_t, esp_lcd_dpi_panel_event_data_t *, void *) {
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(frameStarted, &woken);
    return woken == pdTRUE;
}

/**
 * Writes the rows of an area of image 'index' back from the cache (whole
 * rows: a row is contiguous).
 */
void writeBack(int index, const hal::dsi::Area *area) {
    uint16_t *first = images[index] + (size_t)area->y * (size_t)opened.width;
    size_t size = (size_t)area->height * (size_t)opened.width * sizeof(uint16_t);
    esp_cache_msync(first, size, ESP_CACHE_MSYNC_FLAG_DIR_C2M | ESP_CACHE_MSYNC_FLAG_UNALIGNED);
}

} // namespace

namespace hal {
namespace dsi {

bool open(const Settings *settings) {
    opened = *settings;

    // the PHY powered by its regulator (kept when the link is opened again)
    if (settings->phyLdoChannel >= 0 && phyPower == nullptr) {
        esp_ldo_channel_config_t ldo = {};
        ldo.chan_id = settings->phyLdoChannel;
        ldo.voltage_mv = settings->phyLdoMv;
        if (esp_ldo_acquire_channel(&ldo, &phyPower) != ESP_OK) {
            printf("qjsx: dsi: the regulator of the PHY is refused\n");
            return false;
        }
    }

    // the bus: its lanes at their rate
    esp_lcd_dsi_bus_config_t busConfig = {};
    busConfig.bus_id = 0;
    busConfig.num_data_lanes = (uint8_t)settings->lanes;
    busConfig.phy_clk_src = MIPI_DSI_PHY_CLK_SRC_DEFAULT;
    busConfig.lane_bit_rate_mbps = (uint32_t)settings->laneMbps;
    if (esp_lcd_new_dsi_bus(&busConfig, &bus) != ESP_OK) {
        printf("qjsx: dsi: the bus is refused\n");
        return false;
    }

    // the command channel: commands and parameters of 8 bits
    esp_lcd_dbi_io_config_t ioConfig = {};
    ioConfig.virtual_channel = 0;
    ioConfig.lcd_cmd_bits = 8;
    ioConfig.lcd_param_bits = 8;
    if (esp_lcd_new_panel_io_dbi(bus, &ioConfig, &commands) != ESP_OK) {
        printf("qjsx: dsi: the command channel is refused\n");
        return false;
    }

    return true;
}

void close() {
    // the video, then the command channel, then the bus
    if (video != nullptr) {
        esp_lcd_panel_del(video);
        video = nullptr;
    }

    images[0] = nullptr;
    images[1] = nullptr;
    imagesUsed = 0;
    if (commands != nullptr) {
        esp_lcd_panel_io_del(commands);
        commands = nullptr;
    }

    if (bus != nullptr) {
        esp_lcd_del_dsi_bus(bus);
        bus = nullptr;
    }
}

bool command(uint8_t command, const uint8_t *data, size_t size) {
    return esp_lcd_panel_io_tx_param(commands, command, data, size) == ESP_OK;
}

bool startVideo(int count) {
    // a video already running: stopped, its images freed
    if (video != nullptr) {
        esp_lcd_panel_del(video);
        video = nullptr;
        images[0] = nullptr;
        images[1] = nullptr;
        imagesUsed = 0;
    }

    // the video: RGB565, its images, the panel's timings
    int wanted = count == 2 ? 2 : 1;
    esp_lcd_dpi_panel_config_t config = {};
    config.virtual_channel = 0;
    config.dpi_clk_src = MIPI_DSI_DPI_CLK_SRC_DEFAULT;
    config.dpi_clock_freq_mhz = (uint32_t)opened.pixelClockMhz;
    config.in_color_format = LCD_COLOR_FMT_RGB565;
    config.num_fbs = (uint8_t)wanted;
    config.video_timing.h_size = (uint32_t)opened.width;
    config.video_timing.v_size = (uint32_t)opened.height;
    config.video_timing.hsync_pulse_width = (uint32_t)opened.hsyncPulse;
    config.video_timing.hsync_back_porch = (uint32_t)opened.hsyncBackPorch;
    config.video_timing.hsync_front_porch = (uint32_t)opened.hsyncFrontPorch;
    config.video_timing.vsync_pulse_width = (uint32_t)opened.vsyncPulse;
    config.video_timing.vsync_back_porch = (uint32_t)opened.vsyncBackPorch;
    config.video_timing.vsync_front_porch = (uint32_t)opened.vsyncFrontPorch;
    if (esp_lcd_new_panel_dpi(bus, &config, &video) != ESP_OK) {
        printf("qjsx: dsi: the video channel is refused (%d images)\n", wanted);
        video = nullptr;
        return false;
    }

    // with two images, the starts of the frames are told (set before the
    // DMA runs)
    if (wanted == 2) {
        if (frameStarted == nullptr) {
            frameStarted = xSemaphoreCreateBinary();
        }

        esp_lcd_dpi_panel_event_callbacks_t callbacks = {};
        callbacks.on_frame_buf_complete = &onFrameStarted;
        esp_lcd_dpi_panel_register_event_callbacks(video, &callbacks, nullptr);
    }

    // started: the DMA sends the first image from now on
    if (esp_lcd_panel_init(video) != ESP_OK) {
        printf("qjsx: dsi: the video does not start\n");
        esp_lcd_panel_del(video);
        video = nullptr;
        return false;
    }

    // its images
    void *first = nullptr;
    void *second = nullptr;
    esp_err_t found = ESP_OK;
    if (wanted == 2) {
        found = esp_lcd_dpi_panel_get_frame_buffer(video, 2, &first, &second);
    } else {
        found = esp_lcd_dpi_panel_get_frame_buffer(video, 1, &first);
    }

    if (found != ESP_OK) {
        printf("qjsx: dsi: no frame buffer\n");
        esp_lcd_panel_del(video);
        video = nullptr;
        return false;
    }

    // the first image is shown: with two, the second is drawn into
    images[0] = (uint16_t *)first;
    images[1] = (uint16_t *)second;
    imagesUsed = wanted;
    drawn = wanted == 2 ? 1 : 0;
    return true;
}

int imageCount() {
    return imagesUsed;
}

uint16_t *drawImage() {
    return imagesUsed == 0 ? nullptr : images[drawn];
}

void present(const Area *areas, int count) {
    // each area written back from the cache
    for (int i = 0; i < count; i++) {
        writeBack(drawn, &areas[i]);
    }

    // one image: the DMA reads it as it comes
    if (imagesUsed < 2) {
        return;
    }

    // two: the image drawn chosen for the next frame (draw_bitmap with a
    // pointer into it copies nothing: it writes a row back and chooses it)
    uint16_t *shown = images[drawn];
    xSemaphoreTake(frameStarted, 0);
    esp_lcd_panel_draw_bitmap(video, 0, 0, opened.width, 1, shown);

    // a frame that started before the choice does not count: the next one
    // starts from the image drawn
    xSemaphoreTake(frameStarted, 0);
    xSemaphoreTake(frameStarted, FRAME_WAIT);

    // the other image, no longer read: the areas copied into it, row by row,
    // then it is the one to draw into
    int other = 1 - drawn;
    uint16_t *target = images[other];
    for (int i = 0; i < count; i++) {
        const Area *area = &areas[i];
        size_t rowBytes = (size_t)area->width * sizeof(uint16_t);
        for (int row = area->y; row < area->y + area->height; row++) {
            size_t offset = (size_t)row * (size_t)opened.width + (size_t)area->x;
            memcpy(target + offset, shown + offset, rowBytes);
        }
    }

    drawn = other;
}

} // namespace dsi
} // namespace hal
