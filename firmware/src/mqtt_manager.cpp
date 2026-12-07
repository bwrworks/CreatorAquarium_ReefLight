#include "mqtt_manager.h"
#include <WiFi.h>
#include "storage_manager.h"
#include "ota_manager.h"

MqttManager mqttManager;

MqttManager::MqttManager()
    : mqttClient(secureClient),
      broker(""),
      brokerPort(DEFAULT_MQTT_PORT),
      username(""),
      password(""),
      devId(DEFAULT_DEVICE_ID),
      lastReconnectAttempt(0),
      reconnectInterval(2000),
      lastHeartbeatMillis(0),
      lastCmdMillis(0),
      stateDirty(false) {}

void MqttManager::setupTopics() {
    topicState       = "reef/" + devId + "/state";
    topicStatus      = "reef/" + devId + "/status";
    topicCmdWildcard = "reef/" + devId + "/cmd/#";
}

void MqttManager::begin(const char* brokerHost, uint16_t port, const char* user, const char* pass, const char* deviceId) {
    broker = brokerHost;
    brokerPort = port;
    username = user;
    password = pass;
    devId = (deviceId && strlen(deviceId) > 0) ? deviceId : DEFAULT_DEVICE_ID;

    setupTopics();

    // Enable TLS encryption for HiveMQ Cloud (port 8883)
    secureClient.setInsecure();
    secureClient.setTimeout(10000); // 10000ms = 10s socket timeout

    mqttClient.setServer(broker.c_str(), brokerPort);
    mqttClient.setBufferSize(2048); // Allow large schedule payloads
    mqttClient.setKeepAlive(30);
    mqttClient.setSocketTimeout(15);
    mqttClient.setCallback([this](char* topic, byte* payload, unsigned int length) {
        this->handleIncomingMessage(topic, payload, length);
    });

    // Launch FreeRTOS Task on Core 0 for networking
    xTaskCreatePinnedToCore(
        MqttManager::taskFunction,
        "MqttTask",
        10240, // 10KB stack required for mbedTLS TLS negotiation
        this,
        1, // Priority 1
        NULL,
        0  // Core 0
    );
}

void MqttManager::taskFunction(void* param) {
    MqttManager* mgr = (MqttManager*)param;
    for (;;) {
        mgr->loop();
        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

bool MqttManager::isConnected() {
    return mqttClient.connected();
}

void MqttManager::connectToBroker() {
    if (WiFi.status() != WL_CONNECTED || broker.length() == 0) return;

    // Terminate any stale socket before re-negotiating TLS session
    secureClient.stop();

    Serial.printf("[MQTT] Connecting to HiveMQ Cloud %s:%d as %s...\n",
                  broker.c_str(), brokerPort, devId.c_str());

    // Always connect using domain name so TLS Server Name Indication (SNI) is preserved for HiveMQ Cloud
    mqttClient.setServer(broker.c_str(), brokerPort);

    // LWT: Status topic with payload "offline", QoS 1, retained = true (TDD §4 & SRS FR-14)
    String clientId = devId + "-" + String(random(1000, 9999));
    bool success = false;
    if (username.length() > 0) {
        success = mqttClient.connect(clientId.c_str(), username.c_str(), password.c_str(),
                                    topicStatus.c_str(), 1, true, "offline");
    } else {
        success = mqttClient.connect(clientId.c_str(), topicStatus.c_str(), 1, true, "offline");
    }

    if (success) {
        Serial.println("[MQTT] Connected to broker successfully!");
        reconnectInterval = 2000; // Reset backoff

        // 1. Publish "online" status (retained, QoS 1)
        mqttClient.publish(topicStatus.c_str(), "online", true);

        // 2. Subscribe to all command topics
        mqttClient.subscribe(topicCmdWildcard.c_str(), 1);
        Serial.printf("[MQTT] Subscribed to %s\n", topicCmdWildcard.c_str());

        // 3. Mark boot as confirmed in NVS if this is first successful connect post-OTA
        storageManager.markBootConfirmed();

        // 4. Publish full retained state immediately
        publishState();
    } else {
        Serial.printf("[MQTT] Connect failed, rc=%d. Retrying in %lu ms\n",
                      mqttClient.state(), reconnectInterval);
        secureClient.stop();
        reconnectInterval = min(reconnectInterval * 2, 60000UL); // Exponential backoff max 60s
    }
}

void MqttManager::loop() {
    if (WiFi.status() != WL_CONNECTED) {
        return;
    }

    if (!mqttClient.connected()) {
        unsigned long now = millis();
        if (now - lastReconnectAttempt > reconnectInterval) {
            lastReconnectAttempt = now;
            connectToBroker();
        }
    } else {
        mqttClient.loop();

        unsigned long now = millis();
        // Periodic heartbeat publish every 15 seconds, or if state is dirty and active commands have settled for 800ms
        bool dirtySettled = stateDirty && (now - lastCmdMillis >= 800UL);
        bool heartbeat = (now - lastHeartbeatMillis >= 15000UL);
        if (dirtySettled || heartbeat) {
            lastHeartbeatMillis = now;
            stateDirty = false;
            publishState();
        }
    }
}

void MqttManager::publishState() {
    if (!mqttClient.connected()) return;

    // Re-assert online status alongside state
    mqttClient.publish(topicStatus.c_str(), "online", true);

    DeviceStateSnapshot state = scheduleEngine.getStateSnapshot(WiFi.status() == WL_CONNECTED, true);

    JsonDocument doc;
    doc["mode"] = state.mode;

    JsonObject live = doc["live"].to<JsonObject>();
    live["blue"]  = round(state.live.blue  * 10.0f) / 10.0f;
    live["white"] = round(state.live.white * 10.0f) / 10.0f;
    live["uv"]    = round(state.live.uv    * 10.0f) / 10.0f;
    live["fan"]   = round(state.live.fan   * 10.0f) / 10.0f;

    if (state.manualOverrideExpiresAt.length() > 0) {
        doc["manualOverrideExpiresAt"] = state.manualOverrideExpiresAt;
    } else {
        doc["manualOverrideExpiresAt"] = nullptr;
    }

    doc["activeScheduleId"] = state.activeScheduleId;
    doc["activeScheduleName"] = state.activeScheduleName;

    if (state.activeScheduleKeyframes.size() >= 2) {
        JsonArray kfs = doc["activeScheduleKeyframes"].to<JsonArray>();
        for (const auto& k : state.activeScheduleKeyframes) {
            JsonObject ko = kfs.add<JsonObject>();
            ko["time"] = k.timeStr;
            ko["blue"] = k.blue;
            ko["white"] = k.white;
            ko["uv"] = k.uv;
        }
    }

    if (state.acclimation.active) {
        JsonObject acc = doc["acclimation"].to<JsonObject>();
        acc["active"] = true;
        acc["scheduleId"] = state.acclimation.scheduleId;
        acc["startPct"] = state.acclimation.startPct;
        acc["daysTotal"] = state.acclimation.daysTotal;
        acc["startedAt"] = state.acclimation.startedAt;
    } else {
        doc["acclimation"] = nullptr;
    }

    doc["time"] = state.time;
    doc["wifiConnected"] = state.wifiConnected;
    doc["cloudConnected"] = true;
    doc["firmwareVersion"] = state.firmwareVersion;
    doc["masterOn"] = state.masterOn;
    doc["fanInverted"] = state.fanInverted;
    doc["fanManualOverride"] = state.fanManualOverride;
    doc["displayBrightness"] = state.displayBrightness;

    JsonObject pt = doc["pinTest"].to<JsonObject>();
    pt["active"] = state.pinTest.active;
    pt["gpio18"] = round(state.pinTest.gpio18 * 10.0f) / 10.0f;
    pt["gpio19"] = round(state.pinTest.gpio19 * 10.0f) / 10.0f;
    pt["gpio32"] = round(state.pinTest.gpio32 * 10.0f) / 10.0f;
    pt["gpio33"] = round(state.pinTest.gpio33 * 10.0f) / 10.0f;

    char buffer[1792];
    size_t len = serializeJson(doc, buffer, sizeof(buffer));

    // Retained QoS 1 publish
    mqttClient.publish(topicState.c_str(), (const uint8_t*)buffer, len, true);
}

void MqttManager::handleIncomingMessage(char* topic, byte* payload, unsigned int length) {
    char payloadStr[length + 1];
    memcpy(payloadStr, payload, length);
    payloadStr[length] = '\0';

    Serial.printf("[MQTT CMD] Received on topic '%s': %s\n", topic, payloadStr);

    String topicStr = String(topic);
    String prefix = "reef/" + devId + "/cmd/";

    if (!topicStr.startsWith(prefix)) return;
    String cmd = topicStr.substring(prefix.length());
    lastCmdMillis = millis();

    // Release boot quiet hold immediately on any cloud command
    scheduleEngine.releaseBootHold();

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payloadStr);

    if (cmd == "channels") {
        if (!err) {
            float b  = doc["blue"]  | 0.0f;
            float w  = doc["white"] | 0.0f;
            float uv = doc["uv"]    | 0.0f;
            scheduleEngine.setManualChannels(b, w, uv);
            stateDirty = true;
        }
    } else if (cmd == "pintest") {
        if (!err) {
            bool active = doc["active"] | false;
            float g18 = doc["gpio18"] | 0.0f;
            float g19 = doc["gpio19"] | 0.0f;
            float g32 = doc["gpio32"] | 0.0f;
            float g33 = doc["gpio33"] | 0.0f;
            scheduleEngine.setPinTest(active, g18, g19, g32, g33);
            stateDirty = true;
            Serial.printf("[MQTT CMD] PinTest active=%s (18:%.1f%% 19:%.1f%% 32:%.1f%% 33:%.1f%%)\n",
                          active ? "YES" : "NO", g18, g19, g32, g33);
        }
    } else if (cmd == "mode") {
        if (!err) {
            String mode = doc["mode"] | "auto";
            scheduleEngine.setMode(mode);
            stateDirty = true;
        }
    } else if (cmd == "fan") {
        float val = 0.0f;
        if (!err) {
            if (doc["value"].is<float>()) {
                val = doc["value"].as<float>();
            } else if (doc["fan"].is<float>()) {
                val = doc["fan"].as<float>();
            } else if (doc.is<float>()) {
                val = doc.as<float>();
            }
        } else {
            val = (float)atof(payloadStr);
        }
        val = constrain(val, 0.0f, 100.0f);
        scheduleEngine.setFan(val);
        stateDirty = true;
    } else if (cmd == "fanpol" || cmd == "fan_polarity") {
        bool inv = false;
        if (!err) {
            if (doc["inverted"].is<bool>()) inv = doc["inverted"].as<bool>();
            else if (doc["value"].is<int>()) inv = doc["value"].as<int>() > 0;
            else if (doc["inv"].is<bool>()) inv = doc["inv"].as<bool>();
        } else {
            inv = (atoi(payloadStr) > 0);
        }
        storageManager.setFanInverted(inv);
        ledcDriver.setFanInverted(inv);
        stateDirty = true;
        Serial.printf("[MQTT CMD] Fan polarity set to %s\n", inv ? "INVERTED (Active-Low)" : "NORMAL (Active-High)");
    } else if (cmd == "display" || cmd == "display_brightness") {
        int bright = 255;
        if (!err) {
            if (doc["brightness"].is<int>()) bright = doc["brightness"].as<int>();
            else if (doc["value"].is<int>()) bright = doc["value"].as<int>();
            else if (doc.is<int>()) bright = doc.as<int>();
        } else {
            bright = atoi(payloadStr);
        }
        bright = constrain(bright, 0, 255);
        scheduleEngine.setDisplayBrightness(bright);
        stateDirty = true;
        Serial.printf("[MQTT CMD] Display brightness set to %d\n", bright);
    } else if (cmd == "master") {
        if (!err) {
            bool on = true;
            if (doc["master"].is<bool>()) {
                on = doc["master"].as<bool>();
            } else if (doc["master"].is<int>()) {
                on = doc["master"].as<int>() > 0;
            } else {
                on = doc["master"] | true;
            }
            scheduleEngine.setMasterOn(on);
            stateDirty = true;
        }
    } else if (cmd == "schedule") {
        if (!err) {
            String action = doc["action"] | "save";
            if (action == "delete") {
                const char* id = doc["id"];
                if (id) storageManager.deleteSchedule(String(id));
            } else {
                storageManager.saveSchedule(String(payloadStr));
                scheduleEngine.setMode("auto");
                storageManager.saveMode("auto");
            }
            scheduleEngine.reloadConfig();
            stateDirty = true;
        }
    } else if (cmd == "weekly") {
        if (!err) {
            storageManager.saveWeeklyAssignment(String(payloadStr));
            scheduleEngine.setMode("auto");
            storageManager.saveMode("auto");
            scheduleEngine.reloadConfig();
            stateDirty = true;
        }
    } else if (cmd == "photoperiod") {
        if (!err) {
            String startTime = doc["start"] | "12:00";
            String endTime = doc["end"] | "21:00";
            int rampMin = doc["rampMin"] | 60;
            float blue = doc["blue"] | 50.0f;
            float white = doc["white"] | 25.0f;
            float uv = doc["uv"] | 40.0f;

            int sh = 12, sm = 0, eh = 21, em = 0;
            sscanf(startTime.c_str(), "%d:%d", &sh, &sm);
            sscanf(endTime.c_str(), "%d:%d", &eh, &em);
            int startMin = sh * 60 + sm;
            int endMin = eh * 60 + em;
            if (endMin <= startMin) endMin = startMin + 540;

            int peakStartMin = startMin + rampMin;
            int peakEndMin = endMin - rampMin;
            if (peakEndMin < peakStartMin) {
                peakStartMin = startMin + (endMin - startMin) / 4;
                peakEndMin = endMin - (endMin - startMin) / 4;
            }

            char peakStartStr[8], peakEndStr[8], startStr[8], endStr[8];
            snprintf(startStr, sizeof(startStr), "%02d:%02d", startMin / 60, startMin % 60);
            snprintf(peakStartStr, sizeof(peakStartStr), "%02d:%02d", peakStartMin / 60, peakStartMin % 60);
            snprintf(peakEndStr, sizeof(peakEndStr), "%02d:%02d", peakEndMin / 60, peakEndMin % 60);
            snprintf(endStr, sizeof(endStr), "%02d:%02d", endMin / 60, endMin % 60);

            char dynamicName[64];
            float durHours = (endMin - startMin) / 60.0f;
            snprintf(dynamicName, sizeof(dynamicName), "Reef Growth (%.1fh: %s-%s)", durHours, startStr, endStr);

            JsonDocument schedDoc;
            schedDoc["id"] = "reef_growth";
            schedDoc["name"] = dynamicName;
            JsonArray kfs = schedDoc["keyframes"].to<JsonArray>();

            JsonObject k0 = kfs.add<JsonObject>(); k0["time"] = "00:00"; k0["blue"] = 0; k0["white"] = 0; k0["uv"] = 0;
            JsonObject k1 = kfs.add<JsonObject>(); k1["time"] = startStr; k1["blue"] = 0; k1["white"] = 0; k1["uv"] = 0;
            JsonObject k2 = kfs.add<JsonObject>(); k2["time"] = peakStartStr; k2["blue"] = blue; k2["white"] = white; k2["uv"] = uv;
            JsonObject k3 = kfs.add<JsonObject>(); k3["time"] = peakEndStr; k3["blue"] = blue; k3["white"] = white; k3["uv"] = uv;
            JsonObject k4 = kfs.add<JsonObject>(); k4["time"] = endStr; k4["blue"] = 0; k4["white"] = 0; k4["uv"] = 0;
            JsonObject k5 = kfs.add<JsonObject>(); k5["time"] = "23:59"; k5["blue"] = 0; k5["white"] = 0; k5["uv"] = 0;

            String schedJson;
            serializeJson(schedDoc, schedJson);
            storageManager.saveSchedule(schedJson);

            String weeklyJson = "{\"mon\":\"reef_growth\",\"tue\":\"reef_growth\",\"wed\":\"reef_growth\",\"thu\":\"reef_growth\",\"fri\":\"reef_growth\",\"sat\":\"reef_growth\",\"sun\":\"reef_growth\"}";
            storageManager.saveWeeklyAssignment(weeklyJson);

            scheduleEngine.setMode("auto");
            storageManager.saveMode("auto");
            scheduleEngine.reloadConfig();
            stateDirty = true;
            Serial.printf("[MQTT CMD] Photoperiod updated: %s to %s (B:%.0f%% W:%.0f%% UV:%.0f%%)\n",
                          startStr, endStr, blue, white, uv);
        }
    } else if (cmd == "acclimation") {
        if (!err) {
            String action = doc["action"] | "";
            if (action == "start") {
                String schedId = doc["scheduleId"] | "reef_growth";
                float startPct = doc["startPct"] | 50.0f;
                int days = doc["days"] | 14;
                scheduleEngine.startAcclimation(schedId, startPct, days);
            } else if (action == "cancel") {
                scheduleEngine.cancelAcclimation();
            }
            stateDirty = true;
        }
    } else if (cmd == "time") {
        // Fallback direct time push from mobile app
        if (!err) {
            if (doc["epoch"].is<long>() && doc["epoch"].as<long>() > 1700000000L) {
                rtcManager.setTimeFromEpoch((time_t)doc["epoch"].as<long>());
                stateDirty = true;
            } else if (doc["time"].is<const char*>() || doc["iso"].is<const char*>()) {
                String timeIso = doc["time"].is<const char*>() ? doc["time"].as<String>() : doc["iso"].as<String>();
                rtcManager.setTimeFromISO(timeIso);
                stateDirty = true;
            }
        }
    } else if (cmd == "ota") {
        if (!err) {
            if (!doc["url"].is<const char*>() || !doc["token"].is<const char*>() || !doc["sha256"].is<const char*>()) {
                Serial.println("[MQTT ERROR] Rejected OTA command: 'url', 'token', and 'sha256' are all mandatory.");
            } else {
                String url = doc["url"].as<String>();
                String token = doc["token"].as<String>();
                String sha256 = doc["sha256"].as<String>();
                Serial.printf("[MQTT] Authorized OTA update requested from %s\n", url.c_str());
                otaManager.startOtaUpdate(url, token, sha256);
            }
        }
    }
}
