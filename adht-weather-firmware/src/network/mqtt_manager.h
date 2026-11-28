#ifndef MQTT_MANAGER_H
#define MQTT_MANAGER_H

#include "../config.h"
#include "../types.h"
#include "mqtt_backlog.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>

typedef void (*CommandCallback)(const String &cmd, const String &payload, const String &requestId, const String &expiresAt);
typedef void (*ConfigUpdateCallback)(const ConfigUpdatePatch &patch);

class MqttManager {
public:
    MqttManager();
    void begin();
    void loop();
    bool isConnected();
    bool isLiveLeaseActive() const;
    void setSensorHealth(bool sensorOk, bool dhtFault);
    void publishTelemetry(const WeatherData &data, int rssi);
    void publishMinuteLog(const MinuteLogSample &sample);
    void publishDeviceStatus(bool sensorOk, bool dhtFault);
    void publishEvent(const char *type, const char *metric, bool active);
    void publishOperationAck(
        const char *requestId,
        const char *kind,
        const char *status,
        uint32_t version = 0,
        const char *errorCode = nullptr,
        const char *errorMessage = nullptr);
    void setCommandCallback(CommandCallback cb);
    void setConfigCallback(ConfigUpdateCallback cb);

private:
    static constexpr size_t TELEMETRY_BACKLOG_CAPACITY = 12;
    static constexpr size_t TELEMETRY_PAYLOAD_MAX_BYTES = 896;
    using BacklogQueue = MqttBacklogQueue<TELEMETRY_BACKLOG_CAPACITY, TELEMETRY_PAYLOAD_MAX_BYTES>;

    WiFiClientSecure secureClient;
    PubSubClient mqttClient;
    uint32_t lastReconnectAttempt;
    CommandCallback onCommand;
    ConfigUpdateCallback onConfig;

    char bootId[17];
    uint32_t bootCounter;
    uint32_t telemetrySequence;
    uint32_t statusSequence;
    uint32_t eventSequence;
    bool liveLeaseActive;
    uint32_t liveLeaseExpiresMs;
    uint64_t liveLeaseVersion;
    BacklogQueue backlog;
    bool hasPendingStatus;
    char pendingStatusPayload[256];
    bool lastSensorOk;
    bool lastDhtFault;

    void enqueueBacklog(const char *topic, const char *payload, bool retain = false);
    void flushBacklog();
    void flushPendingAcks();
    bool reconnect();
    void onMessageReceived(char *topic, byte *payload, unsigned int length);
    static void staticCallback(char *topic, byte *payload, unsigned int length);
};

extern MqttManager mqttMgr;

#endif // MQTT_MANAGER_H
