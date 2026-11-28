#ifndef MQTT_BACKLOG_H
#define MQTT_BACKLOG_H

#include <cstddef>
#include <cstdio>
#include <cstring>

// Fixed-capacity FIFO ring buffer for offline/failed MQTT publishes.
template <size_t Capacity, size_t MaxPayloadBytes>
class MqttBacklogQueue {
public:
    struct Entry {
        char topic[72];
        char payload[MaxPayloadBytes];
        bool retain;
    };

    MqttBacklogQueue() : head_(0), count_(0) {
        memset(entries_, 0, sizeof(entries_));
    }

    void enqueue(const char *topic, const char *payload, bool retain = false) {
        if (!topic || !payload || payload[0] == '\0') return;
        size_t writeIdx;
        if (count_ < Capacity) {
            writeIdx = (head_ + count_) % Capacity;
            count_++;
        } else {
            // Ring buffer full: overwrite oldest entry
            writeIdx = head_;
            head_ = (head_ + 1) % Capacity;
        }
        snprintf(entries_[writeIdx].topic, sizeof(entries_[writeIdx].topic), "%s", topic);
        snprintf(entries_[writeIdx].payload, MaxPayloadBytes, "%s", payload);
        entries_[writeIdx].retain = retain;
    }

    bool empty() const { return count_ == 0; }
    size_t size() const { return count_; }

    const Entry *peek() const {
        return count_ > 0 ? &entries_[head_] : nullptr;
    }

    void pop() {
        if (count_ == 0) return;
        head_ = (head_ + 1) % Capacity;
        count_--;
    }

private:
    Entry entries_[Capacity];
    size_t head_;
    size_t count_;
};

#endif // MQTT_BACKLOG_H
