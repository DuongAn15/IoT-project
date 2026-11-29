#include <cassert>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>
#include "../src/network/dht_fault_tracker.h"
#include "../src/network/mqtt_backlog.h"

namespace {

struct PublishedMsg {
    std::string topic;
    std::string payload;
    bool retain;
};

// Mirrors MqttManager status/event/backlog/reconnect behavior using the production
// DhtFaultTracker and MqttBacklogQueue components.
struct SimulatedMqttClient {
    bool connected = true;
    bool failNextPublish = false;
    bool lastSensorOk = true;
    bool lastDhtFault = false;
    bool hasPendingStatus = false;
    std::string pendingStatusPayload;
    uint32_t statusSeq = 0;
    uint32_t eventSeq = 0;
    const char *deviceId = "adht_weather_01";
    const char *bootId = "boot_test_01";
    MqttBacklogQueue<12, 896> backlog;
    std::vector<PublishedMsg> sent;

    bool rawPublish(const char *topic, const char *payload, bool retain = false) {
        if (!connected) return false;
        if (failNextPublish) {
            failNextPublish = false;
            return false;
        }
        sent.push_back({topic, payload, retain});
        return true;
    }

    void publishDeviceStatus(bool sensorOk, bool dhtFault) {
        lastSensorOk = sensorOk;
        lastDhtFault = dhtFault;
        statusSeq++;
        char buf[256];
        snprintf(buf, sizeof(buf),
                 "{\"status_seq\":%lu,\"status\":\"online\",\"sensor_ok\":%s,\"dht_fault\":%s}",
                 static_cast<unsigned long>(statusSeq),
                 sensorOk ? "true" : "false",
                 dhtFault ? "true" : "false");
        if (!connected || !rawPublish("adht/weather/adht_weather_01/status", buf, true)) {
            pendingStatusPayload = buf;
            hasPendingStatus = true;
        } else {
            hasPendingStatus = false;
        }
    }

    void publishEvent(const char *type, bool active) {
        eventSeq++;
        char buf[256];
        snprintf(buf, sizeof(buf),
                 "{\"event_id\":\"%s:%s:%lu\",\"boot_id\":\"%s\",\"seq\":%lu,\"type\":\"%s\",\"active\":%s}",
                 deviceId, bootId, static_cast<unsigned long>(eventSeq),
                 bootId, static_cast<unsigned long>(eventSeq),
                 type, active ? "true" : "false");
        if (!backlog.empty() || !connected || !rawPublish("adht/weather/adht_weather_01/events", buf, false)) {
            backlog.enqueue("adht/weather/adht_weather_01/events", buf, false);
        }
    }

    void reconnect() {
        connected = true;
        publishDeviceStatus(lastSensorOk, lastDhtFault);
        flushBacklog();
    }

    void flushBacklog() {
        if (hasPendingStatus && connected) {
            if (rawPublish("adht/weather/adht_weather_01/status", pendingStatusPayload.c_str(), true)) {
                hasPendingStatus = false;
            }
        }
        while (!backlog.empty() && connected) {
            const auto *entry = backlog.peek();
            if (!entry || !rawPublish(entry->topic, entry->payload, entry->retain)) {
                break;
            }
            backlog.pop();
        }
    }
};

void stepSensor(DhtFaultTracker &tracker, SimulatedMqttClient &mqtt, bool dhtOk) {
    bool dhtFault = !dhtOk;
    mqtt.lastSensorOk = dhtOk;
    mqtt.lastDhtFault = dhtFault;
    if (tracker.observe(dhtFault)) {
        mqtt.publishDeviceStatus(dhtOk, dhtFault);
        mqtt.publishEvent(dhtFault ? "SENSOR_FAULT" : "SENSOR_RECOVERED", dhtFault);
    }
}

void testHealthyOfflineFaultRecoverReconnect() {
    DhtFaultTracker tracker;
    SimulatedMqttClient mqtt;

    // 1. Healthy online
    stepSensor(tracker, mqtt, true);
    assert(mqtt.sent.empty());

    // 2. Offline -> fault -> steady fault -> recover -> steady healthy
    mqtt.connected = false;
    stepSensor(tracker, mqtt, false);
    stepSensor(tracker, mqtt, false);
    stepSensor(tracker, mqtt, true);
    stepSensor(tracker, mqtt, true);
    assert(mqtt.sent.empty());
    assert(mqtt.backlog.size() == 2);

    // 3. Reconnect: status first (healthy), then SENSOR_FAULT (seq 1), then SENSOR_RECOVERED (seq 2)
    mqtt.reconnect();
    assert(mqtt.backlog.empty());
    assert(mqtt.sent.size() == 3);
    assert(mqtt.sent[0].topic == "adht/weather/adht_weather_01/status");
    assert(mqtt.sent[0].retain == true);
    assert(mqtt.sent[0].payload.find("\"sensor_ok\":true,\"dht_fault\":false") != std::string::npos);
    assert(mqtt.sent[1].topic == "adht/weather/adht_weather_01/events");
    assert(mqtt.sent[1].payload.find("\"type\":\"SENSOR_FAULT\"") != std::string::npos);
    assert(mqtt.sent[1].payload.find("\"seq\":1") != std::string::npos);
    assert(mqtt.sent[2].topic == "adht/weather/adht_weather_01/events");
    assert(mqtt.sent[2].payload.find("\"type\":\"SENSOR_RECOVERED\"") != std::string::npos);
    assert(mqtt.sent[2].payload.find("\"seq\":2") != std::string::npos);
}

void testHealthyOfflineFaultReconnectStillFaulty() {
    DhtFaultTracker tracker;
    SimulatedMqttClient mqtt;

    mqtt.connected = false;
    stepSensor(tracker, mqtt, false);
    stepSensor(tracker, mqtt, false);
    assert(mqtt.backlog.size() == 1);

    mqtt.reconnect();
    assert(mqtt.sent.size() == 2);
    assert(mqtt.sent[0].payload.find("\"sensor_ok\":false,\"dht_fault\":true") != std::string::npos);
    assert(mqtt.sent[1].payload.find("\"type\":\"SENSOR_FAULT\"") != std::string::npos);
}

void testFaultOfflineRecoverReconnect() {
    DhtFaultTracker tracker;
    SimulatedMqttClient mqtt;

    // Start in fault while online
    stepSensor(tracker, mqtt, false);
    assert(mqtt.sent.size() == 2);
    mqtt.sent.clear();

    // Go offline, recover, reconnect
    mqtt.connected = false;
    stepSensor(tracker, mqtt, true);
    assert(mqtt.backlog.size() == 1);

    mqtt.reconnect();
    assert(mqtt.sent.size() == 2);
    assert(mqtt.sent[0].payload.find("\"sensor_ok\":true,\"dht_fault\":false") != std::string::npos);
    assert(mqtt.sent[1].payload.find("\"type\":\"SENSOR_RECOVERED\"") != std::string::npos);
}

void testPublishFailurePreservesEventIdSeqAndOrder() {
    DhtFaultTracker tracker;
    SimulatedMqttClient mqtt;

    // Online publish fails on first event -> queued with seq=1
    mqtt.failNextPublish = true;
    mqtt.publishEvent("SENSOR_FAULT", true);
    assert(mqtt.sent.empty());
    assert(mqtt.backlog.size() == 1);

    // Second event while backlog non-empty -> also queued (seq=2) to preserve FIFO order
    mqtt.publishEvent("SENSOR_RECOVERED", false);
    assert(mqtt.sent.empty());
    assert(mqtt.backlog.size() == 2);

    // Flush succeeds -> exact same event_id and seq in FIFO order
    mqtt.flushBacklog();
    assert(mqtt.backlog.empty());
    assert(mqtt.sent.size() == 2);
    assert(mqtt.sent[0].payload.find("\"event_id\":\"adht_weather_01:boot_test_01:1\"") != std::string::npos);
    assert(mqtt.sent[0].payload.find("\"seq\":1") != std::string::npos);
    assert(mqtt.sent[1].payload.find("\"event_id\":\"adht_weather_01:boot_test_01:2\"") != std::string::npos);
    assert(mqtt.sent[1].payload.find("\"seq\":2") != std::string::npos);
}

} // namespace

int main() {
    testHealthyOfflineFaultRecoverReconnect();
    testHealthyOfflineFaultReconnectStillFaulty();
    testFaultOfflineRecoverReconnect();
    testPublishFailurePreservesEventIdSeqAndOrder();
    printf("All 4 firmware DHT transition & backlog tests passed.\n");
    return 0;
}
