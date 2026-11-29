#!/usr/bin/env python3
"""
====================================================================
ADHT SMART WEATHER STATION - COMPANION NODE SIMULATOR
====================================================================
Script mô phỏng các trạm thời tiết ESP32 ảo (chạy song song với trạm
vật lý adht_weather_01) gửi dữ liệu lên EMQX Cloud và nhận lệnh từ App.

Lưu ý:
- Trạm 01 (adht_weather_01) là thiết bị phần cứng thật của bạn.
- Mặc định script sẽ chạy 2 trạm ảo:
    * Node 2 (adht_weather_02): Nắng gắt, cảnh báo nhiệt cao (>38°C)
    * Node 3 (adht_weather_03): Mưa dông bão, cảnh báo mưa to & gió giật
- Tổng cộng hệ thống sẽ có đúng 3 trạm (1 thật + 2 ảo) để kiểm thử App.
- Chu kỳ gửi mặc định: 5.0 giây (đồng bộ với ESP32 thật).
====================================================================
"""

import os
import sys

# Tự động nạp site-packages từ PlatformIO virtualenv hoặc user local nếu có
def _inject_possible_paths():
    home = os.path.expanduser("~")
    # 1. PlatformIO penv
    penv_lib = os.path.join(home, ".platformio", "penv", "lib")
    if os.path.isdir(penv_lib):
        for entry in os.listdir(penv_lib):
            sp = os.path.join(penv_lib, entry, "site-packages")
            if os.path.isdir(sp) and sp not in sys.path:
                sys.path.insert(0, sp)
    # 2. User local
    local_lib = os.path.join(home, ".local", "lib")
    if os.path.isdir(local_lib):
        for entry in os.listdir(local_lib):
            sp = os.path.join(local_lib, entry, "site-packages")
            if os.path.isdir(sp) and sp not in sys.path:
                sys.path.insert(0, sp)

_inject_possible_paths()

import ssl
import time
import json
import uuid
import random
import signal
import argparse
import threading
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Dict, Any, Optional

try:
    import paho.mqtt.client as mqtt
except ImportError:
    print("\n[!] Không tìm thấy thư viện paho-mqtt trong môi trường Python này.")
    print("    Gợi ý giải pháp:")
    print("    1. Chạy trực tiếp bằng Python của PlatformIO (nơi đã có sẵn thư viện):")
    print("       ~/.platformio/penv/bin/python tools/simulate_nodes.py")
    print("    2. Hoặc cài vào Python hệ thống:")
    print("       python3 -m pip install paho-mqtt --break-system-packages\n")
    sys.exit(1)

# ANSI Colors
C_RESET   = "\033[0m"
C_BOLD    = "\033[1m"
C_RED     = "\033[31m"
C_GREEN   = "\033[32m"
C_YELLOW  = "\033[33m"
C_BLUE    = "\033[34m"
C_MAGENTA = "\033[35m"
C_CYAN    = "\033[36m"
C_WHITE   = "\033[37m"

def find_and_load_env(env_file: str = None) -> Dict[str, str]:
    """Load an explicit env file, or discover the project's .env files."""
    candidate_paths = [env_file] if env_file else [
        os.path.join(os.path.dirname(__file__), "..", "adht-weather-firmware", ".env"),
        os.path.join(os.path.dirname(__file__), "..", ".env"),
        os.path.join(os.path.dirname(__file__), "..", "adht-weather-backend", ".env"),
        os.path.join(os.getcwd(), "adht-weather-firmware", ".env"),
        os.path.join(os.getcwd(), ".env"),
    ]
    env_vars = {}
    found_path = None
    for p in candidate_paths:
        abs_p = os.path.abspath(p)
        if os.path.exists(abs_p):
            found_path = abs_p
            break

    if found_path:
        print(f"{C_CYAN}[ENV] Đang tải cấu hình từ: {found_path}{C_RESET}")
        with open(found_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                env_vars[k.strip()] = v.strip().strip("'\"")
    else:
        if env_file:
            raise ValueError(f"Không tìm thấy file cấu hình: {env_file}")
        print(f"{C_YELLOW}[ENV] Không tìm thấy file .env, sử dụng cấu hình mặc định.{C_RESET}")
    env_vars.update(os.environ)
    return env_vars

# Danh mục cấu hình các Trạm Ảo (Tránh trùng với adht_weather_01 thật)
VIRTUAL_NODE_PROFILES = [
    {
        "id": "adht_weather_02",
        "name": "Trạm 02 Ảo - Nắng Nóng (Cảnh báo Nhiệt cao > 38°C)",
        "color": C_YELLOW,
        "base_temp": 38.6,
        "base_humi": 45.0,
        "base_wind": 2.6,
        "base_rain": 0.0,
        "temp_var": 0.3,
        "humi_var": 0.5,
        "wind_var": 0.4,
    },
    {
        "id": "adht_weather_03",
        "name": "Trạm 03 Ảo - Mưa Dông (Cảnh báo Mưa to & Gió giật)",
        "color": C_CYAN,
        "base_temp": 24.5,
        "base_humi": 92.0,
        "base_wind": 8.5,   # Gió lớn
        "base_rain": 32.0,  # Mưa to 32 mm/h
        "temp_var": 0.2,
        "humi_var": 0.4,
        "wind_var": 1.2,
    },
    {
        "id": "adht_weather_04",
        "name": "Trạm 04 Ảo - Cao Nguyên (Mát mẻ & Độ ẩm cao)",
        "color": C_MAGENTA,
        "base_temp": 19.8,
        "base_humi": 85.0,
        "base_wind": 3.4,
        "base_rain": 2.5,
        "temp_var": 0.2,
        "humi_var": 0.3,
        "wind_var": 0.5,
    }
]

# Profile dự phòng cho Node 1 (chỉ dùng khi người dùng chủ động yêu cầu mô phỏng Node 1)
NODE_01_FALLBACK_PROFILE = {
    "id": "adht_weather_01",
    "name": "Trạm 01 (Mô phỏng thay thế Node Vật lý)",
    "color": C_GREEN,
    "base_temp": 28.5,
    "base_humi": 68.0,
    "base_wind": 2.2,
    "base_rain": 0.0,
    "temp_var": 0.3,
    "humi_var": 0.5,
    "wind_var": 0.4,
}

class SimulatedEsp32Node:
    """Đại diện cho 1 thiết bị ESP32 ảo với đầy đủ cảm biến và giao tiếp MQTTS (khớp firmware hiện tại)."""

    MM_PER_TIP = ((1000000.0 / 9498.0) * 6.0) / 1000.0

    def __init__(
        self,
        profile: Dict[str, Any],
        host: str,
        port: int,
        user: str,
        password: str,
        interval: float = 5.0,
        use_tls: bool = True,
        ca_file: str = None,
        enable_v2: bool = False,
        deployment_id: str = "dep-001",
    ):
        self.profile = profile
        self.device_id = profile["id"]
        self.name = profile["name"]
        self.color = profile["color"]
        self.host = host
        self.port = port
        self.user = user
        self.password = password
        self.interval = interval
        self.use_tls = use_tls
        self.enable_v2 = enable_v2
        self.deployment_id = deployment_id

        self.boot_id = uuid.uuid4().hex[:16]
        self.boot_counter = time.time_ns() // 1000
        self.telemetry_seq = 0
        self.status_seq = 0
        self.window_seq = 0
        self.live_lease_gate = False
        self.live_lease_active = False
        self.live_lease_expires_at = 0.0
        self.live_lease_version = 0
        self.rain_reset_epoch = 0
        self.rain_tip_counter = 0
        self._rain_mm_accumulator = 0.0

        self.temp = profile["base_temp"]
        self.humi = profile["base_humi"]
        self.wind_speed = profile["base_wind"]
        self.wind_max = profile["base_wind"] * 1.3
        self.rain_rate = profile["base_rain"]
        self.rain_total = 0.0
        self.rssi = -60 + random.randint(-8, 5)
        self.start_time = time.time()

        self.sys_config = {
            "temp_max": 38.0,
            "temp_min": 10.0,
            "humi_max": 90.0,
            "wind_max": 15.0,
            "rain_max": 30.0,
            "auto_warning": True,
            "buzzer": True
        }
        self.config_version = 0
        self.applied_command_requests: OrderedDict[str, bool] = OrderedDict()
        self.pending_acks: list[Dict[str, Any]] = []

        self.led_state = False
        self.led_override = False
        self.is_connected = False
        self.running = True
        self._reset_minute_window()

        try:
            from paho.mqtt.enums import CallbackAPIVersion
            self.client = mqtt.Client(CallbackAPIVersion.VERSION2, client_id=self.device_id)
        except (ImportError, AttributeError):
            self.client = mqtt.Client(client_id=self.device_id)

        self.client.username_pw_set(self.user, self.password)

        if self.use_tls:
            context = ssl.create_default_context(cafile=ca_file)
            self.client.tls_set_context(context)
        self.client.reconnect_delay_set(min_delay=1, max_delay=30)

        # LWT trên topic per-device adht/weather/{id}/status (khớp mqtt_manager.cpp P07)
        self._set_will()

        self.client.on_connect = self._on_connect
        self.client.on_disconnect = self._on_disconnect
        self.client.on_message = self._on_message
        self.client.on_connect_fail = self._on_connect_fail

    def _set_will(self) -> None:
        lwt_payload = json.dumps({
            "schema_version": 2,
            "device_id": self.device_id,
            "deployment_id": self.deployment_id,
            "boot_id": self.boot_id,
            "boot_counter": self.boot_counter,
            "status": "offline",
        })
        self.client.will_set(f"adht/weather/{self.device_id}/status", lwt_payload, qos=1, retain=True)

    def _reset_minute_window(self):
        now_dt = datetime.now(timezone.utc)
        self._win_start_dt = now_dt
        self._win_start_ts = time.time()
        self._win_tip_start = self.rain_tip_counter
        self._win_temp_vals = []
        self._win_humi_vals = []
        self._win_wind_vals = []

    def _log(self, msg: str, color: str = None):
        c = color or self.color
        print(f"{c}[{self.device_id}]{C_RESET} {msg}")

    def _on_connect(self, client, userdata, flags, rc, properties=None):
        rc_code = rc if isinstance(rc, int) else getattr(rc, "value", rc)
        if rc_code == 0:
            self.is_connected = True
            protocol = "MQTTS" if self.use_tls else "MQTT"
            self._log(f"✅ Kết nối {protocol} thành công ({self.host}:{self.port})", C_GREEN)

            # Báo Online trên topic per-device adht/weather/{id}/status
            self._publish_status("online", ip=f"192.168.1.{random.randint(10, 250)}")

            # Subscribe topic command, config & live lease định danh riêng của trạm
            self.client.subscribe(f"adht/weather/{self.device_id}/command", qos=1)
            self.client.subscribe(f"adht/weather/{self.device_id}/config", qos=1)
            self.client.subscribe(f"adht/weather/{self.device_id}/live", qos=1)
            self._flush_pending_acks()
        else:
            self._log(f"❌ Kết nối thất bại, mã lỗi = {rc_code}", C_RED)

    def _publish_status(
        self,
        status: str,
        sensor_ok: bool = True,
        dht_fault: bool = False,
        ip: Optional[str] = None,
    ) -> None:
        self.status_seq += 1
        payload: Dict[str, Any] = {
            "schema_version": 2,
            "device_id": self.device_id,
            "deployment_id": self.deployment_id,
            "boot_id": self.boot_id,
            "boot_counter": self.boot_counter,
            "status_seq": self.status_seq,
            "status": status,
            "sensor_ok": sensor_ok,
            "dht_fault": dht_fault,
        }
        if ip:
            payload["ip"] = ip
        self.client.publish(
            f"adht/weather/{self.device_id}/status",
            json.dumps(payload),
            qos=1,
            retain=True,
        )

    def _on_connect_fail(self, client, userdata):
        self.is_connected = False
        self._log(
            f"Không kết nối được {self.host}:{self.port}; đang tự thử lại. "
            "Kiểm tra endpoint, cổng, TLS, firewall/VPN và file cấu hình đã nạp.",
            C_RED,
        )

    def _on_disconnect(self, client, userdata, *args):
        # API v1: rc[, properties]; API v2: flags, reason_code, properties.
        rc = args[1] if len(args) == 3 else args[0]
        self.is_connected = False
        self._log(f"⚠️ Mất kết nối MQTT (code={rc})", C_YELLOW)

    @staticmethod
    def _is_iso_expired(expires_at: Any) -> bool:
        if not isinstance(expires_at, str) or not expires_at.strip():
            return False
        raw = expires_at.strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        try:
            exp_dt = datetime.fromisoformat(raw)
        except ValueError:
            return False
        if exp_dt.tzinfo is None:
            exp_dt = exp_dt.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) > exp_dt

    def _publish_ack(
        self,
        request_id: str,
        kind: str,
        status: str,
        version: Optional[int] = None,
        error_code: Optional[str] = None,
        error_message: Optional[str] = None,
    ) -> None:
        if not request_id:
            return
        payload: Dict[str, Any] = {
            "request_id": request_id,
            "device_id": self.device_id,
            "deployment_id": self.deployment_id,
            "boot_id": self.boot_id,
            "kind": kind,
            "status": status,
        }
        if isinstance(version, int) and version > 0:
            payload["version"] = version
        if error_code:
            payload["error_code"] = error_code
        if error_message:
            payload["error_message"] = error_message

        if not self.is_connected:
            self.pending_acks.append(payload)
            return

        info = self.client.publish(
            f"adht/weather/{self.device_id}/ack",
            json.dumps(payload),
            qos=1,
        )
        rc = getattr(info, "rc", mqtt.MQTT_ERR_SUCCESS)
        if rc != mqtt.MQTT_ERR_SUCCESS:
            self.pending_acks.append(payload)

    def _flush_pending_acks(self) -> None:
        if not self.pending_acks or not self.is_connected:
            return
        remaining: list[Dict[str, Any]] = []
        topic = f"adht/weather/{self.device_id}/ack"
        for payload in self.pending_acks:
            info = self.client.publish(topic, json.dumps(payload), qos=1)
            rc = getattr(info, "rc", mqtt.MQTT_ERR_SUCCESS)
            if rc != mqtt.MQTT_ERR_SUCCESS:
                remaining.append(payload)
        self.pending_acks = remaining

    def _remember_command_request(self, request_id: str) -> None:
        if not request_id:
            return
        self.applied_command_requests[request_id] = True
        self.applied_command_requests.move_to_end(request_id)
        while len(self.applied_command_requests) > 64:
            self.applied_command_requests.popitem(last=False)

    def _on_message(self, client, userdata, msg):
        topic = msg.topic
        payload_str = msg.payload.decode("utf-8", errors="ignore")

        if "command" in topic:
            try:
                data = json.loads(payload_str)
                # Kiểm tra xem lệnh có chỉ định device_id cụ thể không
                target = data.get("device_id", "")
                if target and target != self.device_id:
                    return  # Không phải lệnh cho node này

                request_id = str(data.get("request_id") or "")
                dep_id = str(data.get("deployment_id") or "")
                if dep_id and dep_id != self.deployment_id:
                    self._publish_ack(
                        request_id, "command", "rejected",
                        error_code="deployment_mismatch",
                        error_message="Deployment ID mismatch",
                    )
                    return

                if request_id and request_id in self.applied_command_requests:
                    self._publish_ack(request_id, "command", "applied")
                    return

                if self._is_iso_expired(data.get("expires_at")):
                    self._publish_ack(
                        request_id, "command", "failed",
                        error_code="expired",
                        error_message="Command expired before execution",
                    )
                    return

                cmd = str(data.get("cmd") or "")
                arg = str(data.get("arg") or "")
                if cmd not in ("buzzer", "led", "reset", "reboot", "reset_rain"):
                    self._publish_ack(
                        request_id, "command", "rejected",
                        error_code="unknown_command",
                        error_message="Unsupported command",
                    )
                    return

                self._remember_command_request(request_id)
                self._handle_command(cmd, arg)
                self._publish_ack(request_id, "command", "applied")
            except Exception as e:
                self._log(f"Lỗi parse command JSON: {e}", C_RED)

        elif "config" in topic:
            try:
                data = json.loads(payload_str)
                target = data.get("device_id", "")
                if target and target != self.device_id:
                    return

                request_id = str(data.get("request_id") or "")
                dep_id = str(data.get("deployment_id") or "")
                raw_version = data.get("version")
                patch_version = int(raw_version) if isinstance(raw_version, int) and not isinstance(raw_version, bool) else None

                if dep_id and dep_id != self.deployment_id:
                    self._publish_ack(
                        request_id, "config", "rejected",
                        error_code="deployment_mismatch",
                        error_message="Deployment ID mismatch",
                    )
                    return

                if self._is_iso_expired(data.get("expires_at")):
                    self._publish_ack(
                        request_id, "config", "failed",
                        version=patch_version,
                        error_code="expired",
                        error_message="Config update expired",
                    )
                    return

                if patch_version is not None:
                    if patch_version < self.config_version:
                        self._publish_ack(
                            request_id, "config", "rejected",
                            version=self.config_version,
                            error_code="stale_version",
                            error_message="Version is older than active config",
                        )
                        return
                    if patch_version == self.config_version:
                        same_content = True
                        for k, cur_val in self.sys_config.items():
                            if k not in data:
                                continue
                            incoming = data[k]
                            if isinstance(cur_val, bool):
                                if bool(incoming) != cur_val:
                                    same_content = False
                                    break
                            elif isinstance(cur_val, (int, float)):
                                if abs(float(incoming) - float(cur_val)) >= 0.01:
                                    same_content = False
                                    break
                        if same_content:
                            self._publish_ack(request_id, "config", "applied", version=self.config_version)
                        else:
                            self._publish_ack(
                                request_id, "config", "rejected",
                                version=self.config_version,
                                error_code="version_conflict",
                                error_message="Same version with different config payload",
                            )
                        return

                merged = dict(self.sys_config)
                for k in self.sys_config.keys():
                    if k in data:
                        merged[k] = data[k]

                if (
                    merged["temp_min"] >= merged["temp_max"]
                    or merged["temp_min"] < -40.0
                    or merged["temp_max"] > 80.0
                    or merged["humi_max"] < 0.0
                    or merged["humi_max"] > 100.0
                    or merged["wind_max"] < 0.0
                    or merged["wind_max"] > 100.0
                    or merged["rain_max"] < 0.0
                    or merged["rain_max"] > 500.0
                ):
                    self._publish_ack(
                        request_id, "config", "rejected",
                        version=patch_version,
                        error_code="invalid_domain",
                        error_message="Config failed post-merge validation",
                    )
                    return

                self.sys_config = merged
                if patch_version is not None:
                    self.config_version = patch_version
                self._log(f"⚙️ ĐÃ LƯU CẤU HÌNH v{self.config_version} VÀO NVS FLASH: {json.dumps(self.sys_config)}", C_MAGENTA)
                self._publish_ack(request_id, "config", "applied", version=self.config_version)
            except Exception as e:
                self._log(f"Lỗi parse config JSON: {e}", C_RED)

        elif topic.endswith("/live"):
            try:
                data = json.loads(payload_str)
                active = bool(data.get("active", False))
                ttl_sec = min(60, max(0, int(data.get("lease_ttl_sec", 45))))
                lease_version = int(data.get("lease_version", 0) or 0)
                if lease_version and lease_version <= self.live_lease_version:
                    return
                if lease_version:
                    self.live_lease_version = lease_version
                self.live_lease_active = active
                self.live_lease_expires_at = (time.time() + ttl_sec) if active else 0.0
            except Exception as e:
                self._log(f"Lỗi parse live lease JSON: {e}", C_RED)

    def _handle_command(self, cmd: str, arg: str):
        arg_str = str(arg or "").strip()
        if cmd == "buzzer":
            parsed = int(arg_str) if arg_str.isdigit() else 300
            ms = max(50, min(10000, parsed))
            self._log(f"🔔 [LỆNH APP] BẬT CÒI CẢNH BÁO ({ms} ms) -> Bíp... Bíp...", C_RED)
        elif cmd == "led":
            low = arg_str.lower()
            if low in ("on", "true"):
                self.led_override = True
                self.led_state = True
            elif low in ("0", "off", "false"):
                self.led_override = True
                self.led_state = False
            elif low == "auto":
                self.led_override = False
                self.led_state = False
            else:
                self.led_override = True
                self.led_state = not self.led_state
            mode = "MANUAL" if self.led_override else "AUTO"
            st = "BẬT (ON)" if self.led_state else "TẮT (OFF)"
            self._log(f"💡 [LỆNH APP] LED mode={mode} state={st}", C_YELLOW)
        elif cmd in ("reset", "reboot"):
            self._log("🔄 [LỆNH APP] KHỞI ĐỘNG LẠI ESP32 (REBOOT) THEO YÊU CẦU...", C_CYAN)
            self._publish_status("offline")
            self.client.disconnect()
            self.is_connected = False
            time.sleep(0.5)
            self.boot_id = uuid.uuid4().hex[:16]
            self.boot_counter = max(self.boot_counter + 1, time.time_ns() // 1000)
            self.telemetry_seq = 0
            self.status_seq = 0
            self.window_seq = 0
            self.rain_reset_epoch = 0
            self.rain_tip_counter = 0
            self._rain_mm_accumulator = 0.0
            self.rain_total = 0.0
            self.start_time = time.time()
            self._reset_minute_window()
            self._set_will()
            self.client.connect_async(self.host, self.port, keepalive=60)
            self._log("✅ ESP32 đã khởi động lại; đang kết nối MQTT với Will của boot mới", C_GREEN)
        elif cmd == "reset_rain":
            if self.enable_v2 and (time.time() - self._win_start_ts) >= 1.0:
                self._publish_v2_minute_log()
            self.rain_reset_epoch += 1
            self.rain_tip_counter = 0
            self._rain_mm_accumulator = 0.0
            self.rain_total = 0.0
            self.rain_rate = 0.0
            self._reset_minute_window()
            self._log("🌧️ [LỆNH APP] Đã reset lượng mưa & tăng rain_reset_epoch", C_CYAN)
        else:
            self._log(f"❓ Nhận lệnh không xác định: cmd='{cmd}', arg='{arg}'", C_YELLOW)

    def _update_physics(self):
        p = self.profile
        self.temp += random.uniform(-p["temp_var"], p["temp_var"])
        self.temp = max(15.0, min(45.0, self.temp))

        self.humi += random.uniform(-p["humi_var"], p["humi_var"])
        self.humi = max(20.0, min(99.0, self.humi))

        self.wind_speed += random.uniform(-p["wind_var"], p["wind_var"])
        self.wind_speed = max(0.0, min(35.0, self.wind_speed))
        if self.wind_speed > self.wind_max:
            self.wind_max = self.wind_speed

        if p["base_rain"] > 0:
            self.rain_rate += random.uniform(-2.0, 2.0)
            self.rain_rate = max(5.0, min(80.0, self.rain_rate))
            self._rain_mm_accumulator += (self.rain_rate / 3600.0) * self.interval
            tips = int(self._rain_mm_accumulator // self.MM_PER_TIP)
            if tips > 0:
                self._rain_mm_accumulator -= tips * self.MM_PER_TIP
                self.rain_tip_counter += tips
                self.rain_total += tips * self.MM_PER_TIP
        else:
            self.rain_rate = 0.0
            self._rain_mm_accumulator = 0.0

        self._win_temp_vals.append(round(self.temp, 1))
        self._win_humi_vals.append(round(self.humi, 1))
        self._win_wind_vals.append(round(self.wind_speed, 1))

    def _publish_v2_minute_log(self):
        end_dt = datetime.now(timezone.utc)
        cov_ms = max(1000, int((time.time() - self._win_start_ts) * 1000))
        self.window_seq += 1

        t_vals = self._win_temp_vals or [round(self.temp, 1)]
        h_vals = self._win_humi_vals or [round(self.humi, 1)]
        w_vals = self._win_wind_vals or [round(self.wind_speed, 1)]

        payload = {
            "schema_version": 2,
            "type": "minute_log",
            "device_id": self.device_id,
            "deployment_id": self.deployment_id,
            "boot_id": self.boot_id,
            "window_sequence": self.window_seq,
            "clock_quality": "synchronized",
            "interval_start": self._win_start_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "interval_end": end_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "metrics": {
                "temperature": {
                    "unit": "degC",
                    "sum": round(sum(t_vals), 2),
                    "count": len(t_vals),
                    "min": min(t_vals),
                    "max": max(t_vals),
                    "latest": t_vals[-1],
                },
                "humidity": {
                    "unit": "percent_rh",
                    "sum": round(sum(h_vals), 2),
                    "count": len(h_vals),
                    "min": min(h_vals),
                    "max": max(h_vals),
                    "latest": h_vals[-1],
                },
                "wind_speed": {
                    "unit": "m/s",
                    "sum": round(sum(w_vals), 2),
                    "count": len(w_vals),
                    "min": min(w_vals),
                    "max": max(w_vals),
                    "latest": w_vals[-1],
                },
            },
            "rain": {
                "counter_epoch": f"{self.boot_id}:reset-{self.rain_reset_epoch}",
                "calibration_version": "rain-bucket-v1",
                "tip_count_start": self._win_tip_start,
                "tip_count_end": self.rain_tip_counter,
            },
            "quality": {
                "dht_expected_count": len(t_vals),
                "dht_valid_count": len(t_vals),
                "wind_expected_count": len(w_vals),
                "wind_valid_count": len(w_vals),
                "coverage_ms": cov_ms,
                "rain_coverage_ms": cov_ms,
            },
        }
        topic = f"adht/weather/{self.device_id}/telemetry/log"
        self.client.publish(topic, json.dumps(payload), qos=0)
        self._log(f"📦 Published v2 minute_log seq={self.window_seq} (tips {self._win_tip_start}->{self.rain_tip_counter})", C_BLUE)
        self._reset_minute_window()

    def start(self):
        self.client.connect_async(self.host, self.port, keepalive=60)
        self.client.loop_start()

        t = threading.Thread(target=self._telemetry_loop, daemon=True)
        t.start()

    def _telemetry_loop(self):
        while self.running:
            time.sleep(self.interval)
            if not self.is_connected:
                continue

            self._update_physics()
            self.telemetry_seq += 1
            uptime_sec = int(time.time() - self.start_time)

            payload = {
                "device_id": self.device_id,
                "boot_id": self.boot_id,
                "sequence": self.telemetry_seq,
                "sample_id": f"{self.device_id}:{self.boot_id}:{self.telemetry_seq}",
                "temp": round(self.temp, 1),
                "humi": round(self.humi, 1),
                "rain_rate": round(self.rain_rate, 2),
                "rain_total": round(self.rain_total, 2),
                "wind_speed": round(self.wind_speed, 1),
                "wind_max": round(self.wind_max, 1),
                "rssi": self.rssi,
                "uptime": uptime_sec
            }

            raw_json = json.dumps(payload)
            # Chỉ publish telemetry live khi lease còn hiệu lực (nếu bật live_lease_gate)
            if not self.live_lease_gate or (self.live_lease_active and time.time() < self.live_lease_expires_at):
                self.client.publish(f"adht/weather/{self.device_id}/telemetry", raw_json, qos=0)

            if self.enable_v2 and (time.time() - self._win_start_ts) >= 60.0:
                self._publish_v2_minute_log()

            alert_str = ""
            if self.temp >= self.sys_config["temp_max"]:
                alert_str = f" {C_RED}[🔥 HIGH TEMP!]{C_RESET}"
            elif self.wind_speed >= self.sys_config["wind_max"]:
                alert_str = f" {C_YELLOW}[💨 STRONG WIND!]{C_RESET}"
            elif self.rain_rate >= self.sys_config["rain_max"]:
                alert_str = f" {C_CYAN}[🌧️ HEAVY RAIN!]{C_RESET}"

            self._log(
                f"📡 Telemetry ({self.interval}s) -> T: {payload['temp']}°C | H: {payload['humi']}% | "
                f"Gió: {payload['wind_speed']} m/s | Mưa: {payload['rain_rate']} mm/h{alert_str}"
            )

    def stop(self):
        self.running = False
        if self.is_connected:
            self._log("Đang gửi bản tin Offline và ngắt kết nối...", C_YELLOW)
            self._publish_status("offline")
            time.sleep(0.3)
        self.client.loop_stop()
        self.client.disconnect()


def main():
    parser = argparse.ArgumentParser(
        description="Trình mô phỏng trạm thời tiết ESP32 ảo chạy đồng hành cùng trạm thật adht_weather_01"
    )
    parser.add_argument(
        "-n", "--virtual-nodes",
        type=int,
        default=2,
        choices=[1, 2, 3],
        help="Số lượng trạm ảo cần chạy (1: Chỉ adht_weather_02; 2: adht_weather_02 + 03; 3: thêm adht_weather_04; Mặc định: 2)"
    )
    parser.add_argument(
        "-i", "--interval",
        type=float,
        default=5.0,
        help="Chu kỳ phát telemetry tính bằng giây (Mặc định: 5.0 giây, đồng bộ với ESP32 thật)"
    )
    parser.add_argument(
        "--include-node1",
        action="store_true",
        help="Mô phỏng cả adht_weather_01 (Chỉ dùng khi KHÔNG cắm ESP32 thật để tránh xung đột Client ID)"
    )
    parser.add_argument(
        "--env-file",
        help="Đường dẫn file cấu hình (.env hoặc env); ưu tiên hơn tự tìm file",
    )
    parser.add_argument(
        "--v2",
        action="store_true",
        help="Bật phát bản tin v2 minute_log mỗi 60s lên adht/weather/{id}/telemetry/log",
    )
    parser.add_argument(
        "--deployment-id",
        default=None,
        help="deployment_id dùng cho bản tin v2 (mặc định đọc DEPLOYMENT_ID hoặc dep-001)",
    )
    args = parser.parse_args()
    try:
        env = find_and_load_env(args.env_file)
        broker_host = env.get("MQTT_BROKER_HOST", env.get("MQTT_HOST", ""))
        broker_port = int(env.get("MQTT_BROKER_PORT", env.get("MQTT_PORT", "8883")))
        broker_user = env.get("MQTT_USERNAME", env.get("MQTT_USER", "adht_device"))
        broker_pass = env.get("MQTT_PASSWORD", env.get("MQTT_PASS", ""))
        use_tls = env.get("MQTT_USE_TLS", "true").lower() == "true"
        ca_file = env.get("MQTT_CA_FILE") or None
        enable_v2 = args.v2 or env.get("ENABLE_V2_MINUTE_LOG_PUBLISHER", "0") == "1"
        deployment_id = args.deployment_id or env.get("DEPLOYMENT_ID", "dep-001")
        if not broker_host or "xxxx" in broker_host:
            raise ValueError("Thiếu MQTT_BROKER_HOST hợp lệ; chọn đúng file bằng --env-file")
        if "://" in broker_host or "/" in broker_host:
            raise ValueError("MQTT_BROKER_HOST chỉ chứa hostname, không có mqtts:// hoặc đường dẫn")
        if not 1 <= broker_port <= 65535:
            raise ValueError("MQTT_BROKER_PORT phải nằm trong khoảng 1–65535")
        if args.interval <= 0:
            raise ValueError("--interval phải lớn hơn 0")
    except (OSError, ValueError) as error:
        parser.error(str(error))

    print(f"\n{C_BOLD}{C_BLUE}======================================================{C_RESET}")
    print(f"{C_BOLD}{C_BLUE}  🌦️ ADHT SMART WEATHER STATION - COMPANION SIMULATOR {C_RESET}")
    print(f"{C_BOLD}{C_BLUE}======================================================{C_RESET}")
    print(f"• Broker:   {C_WHITE}{broker_host}:{broker_port}{C_RESET}")
    print(f"• TLS:      {'bật (xác thực chứng chỉ)' if use_tls else 'tắt'}")
    print(f"• Chu kỳ:   {C_GREEN}{args.interval} giây/lần{C_RESET}")

    selected_profiles = []
    if args.include_node1:
        print(f"• Chế độ:   {C_YELLOW}Bao gồm cả adht_weather_01 ảo (ESP32 thật đang TẮT){C_RESET}")
        selected_profiles.append(NODE_01_FALLBACK_PROFILE)
    else:
        print(f"• Trạm thật: {C_GREEN}adht_weather_01 (Phần cứng ESP32 trên bàn của bạn){C_RESET}")
        print(f"• Trạm ảo:   {C_CYAN}{args.virtual_nodes} nodes đồng hành (adht_weather_02, ...){C_RESET}")

    for i in range(args.virtual_nodes):
        selected_profiles.append(VIRTUAL_NODE_PROFILES[i])

    print(f"• Tổng cộng: {C_BOLD}{len(selected_profiles) + (0 if args.include_node1 else 1)} Trạm trong hệ thống{C_RESET}")
    print(f"{C_BOLD}{C_BLUE}======================================================{C_RESET}\n")

    nodes = []
    for profile in selected_profiles:
        node = SimulatedEsp32Node(
            profile=profile,
            host=broker_host,
            port=broker_port,
            user=broker_user,
            password=broker_pass,
            interval=args.interval,
            use_tls=use_tls,
            ca_file=ca_file,
            enable_v2=enable_v2,
            deployment_id=deployment_id,
        )
        nodes.append(node)
        node.start()
        time.sleep(0.4)

    print(f"\n{C_GREEN}⚡ Đã khởi động các trạm; đang chờ broker xác nhận kết nối.{C_RESET}")
    print(f"{C_WHITE}👉 Trạm thật: {C_BOLD}adht_weather_01{C_RESET} | Trạm ảo: {C_BOLD}{', '.join([n.device_id for n in nodes])}{C_RESET}")
    print(f"{C_YELLOW}👉 Bấm Ctrl + C để dừng mô phỏng.{C_RESET}\n")

    def handle_exit(sig, frame):
        print(f"\n\n{C_RED}[SIMULATOR] Đang ngắt kết nối các trạm ảo an toàn...{C_RESET}")
        for n in nodes:
            n.stop()
        print(f"{C_GREEN}[SIMULATOR] Đã dừng hoàn tất.{C_RESET}\n")
        sys.exit(0)

    signal.signal(signal.SIGINT, handle_exit)
    signal.signal(signal.SIGTERM, handle_exit)

    while True:
        time.sleep(1)

if __name__ == "__main__":
    main()
