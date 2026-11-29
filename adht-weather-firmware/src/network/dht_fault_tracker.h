#ifndef DHT_FAULT_TRACKER_H
#define DHT_FAULT_TRACKER_H

// Tracks observed DHT fault state transitions independently of MQTT connectivity.
struct DhtFaultTracker {
    bool lastObservedDhtFault = false;

    // Returns true when dhtFault changes from the previous observation and updates state.
    bool observe(bool dhtFault) {
        if (dhtFault == lastObservedDhtFault) {
            return false;
        }
        lastObservedDhtFault = dhtFault;
        return true;
    }
};

#endif // DHT_FAULT_TRACKER_H
