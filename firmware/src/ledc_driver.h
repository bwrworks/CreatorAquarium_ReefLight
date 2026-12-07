#pragma once

#include <Arduino.h>
#include "../include/config.h"

struct ChannelValues {
    float blue;   // 0.0 - 100.0% (10x Royal Blue across GPIO 19 & 32)
    float white;  // 0.0 - 100.0% (4x Day White on GPIO 33)
    float uv;     // 0.0 - 100.0% (2x Actinic UV on GPIO 18)
    float fan;    // 0.0 - 100.0%
};

struct PinTestValues {
    bool active;
    float gpio18;
    float gpio19;
    float gpio32;
    float gpio33;
};

class LedcDriver {
public:
    LedcDriver();
    void begin();
    
    // Set channel percentage 0.0 - 100.0
    void setChannels(float blue, float white, float uv);
    void setPinTest(bool enabled, float gpio18, float gpio19, float gpio32, float gpio33);
    bool isPinTestActive() const { return pinTestValues.active; }
    PinTestValues getPinTestValues() const { return pinTestValues; }
    void setFan(float fan);
    void setFanInverted(bool inverted);
    bool isFanInverted() const { return fanInverted; }
    void setMasterOn(bool enabled);
    bool isMasterOn() const { return masterOn; }
    bool isInitialized() const { return initialized; }

    // Direct access to current applied values
    ChannelValues getAppliedValues() const;
    ChannelValues getTargetValues() const;

    // Smooth soft-start / ramp slew rate update (0% to target on power-on / wake)
    void updateSlew(float maxDeltaPercent = 0.5f);
    bool isSoftStartActive() const { return softStartActive; }
    void disableSoftStart() { softStartActive = false; }
    void applyOutputs();

private:
    bool initialized;
    bool masterOn;
    bool fanInverted;
    bool softStartActive;
    unsigned long bootMillis;
    ChannelValues targetValues;
    ChannelValues appliedValues;
    PinTestValues pinTestValues;
    bool blue1Attached;
    bool blue2Attached;
    bool whiteAttached;
    bool uvAttached;

    void applySingleLedPin(uint8_t pin, uint8_t ledcChannel, bool& attached, float pct);
    void detachAllLedPins();
    uint32_t pctToLedDuty(float pct);
    uint32_t pctToFanDuty(float pct);
};

extern LedcDriver ledcDriver;
