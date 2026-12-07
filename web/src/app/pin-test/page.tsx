'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useDeviceMqtt } from '../../lib/MqttContext';
import { AppleControlSlider } from '../../components/AppleControlSlider';
import { PinTestState } from '../../lib/types';
import {
  Cpu,
  Power,
  PowerOff,
  RotateCcw,
  Zap,
  AlertTriangle,
  Copy,
  Check,
  Eye,
} from 'lucide-react';

type PinKey = 'gpio18' | 'gpio19' | 'gpio32' | 'gpio33';

interface PinMeta {
  key: PinKey;
  gpio: number;
  ledcChannel: number;
  currentRole: string;
  accentColor: string;
  fillGradient: string;
  glowColor: string;
}

const PIN_LIST: PinMeta[] = [
  {
    key: 'gpio18',
    gpio: 18,
    ledcChannel: 0,
    currentRole: 'Currently mapped: Royal Blue 1 (6 LEDs)',
    accentColor: '#3b82f6',
    fillGradient: 'linear-gradient(90deg, #1e40af 0%, #3b82f6 100%)',
    glowColor: 'rgba(59, 130, 246, 0.45)',
  },
  {
    key: 'gpio19',
    gpio: 19,
    ledcChannel: 1,
    currentRole: 'Currently mapped: Royal Blue 2 (4 LEDs)',
    accentColor: '#60a5fa',
    fillGradient: 'linear-gradient(90deg, #1d4ed8 0%, #60a5fa 100%)',
    glowColor: 'rgba(96, 165, 250, 0.45)',
  },
  {
    key: 'gpio32',
    gpio: 32,
    ledcChannel: 3,
    currentRole: 'Currently mapped: Actinic UV (2 LEDs)',
    accentColor: '#a855f7',
    fillGradient: 'linear-gradient(90deg, #6b21a8 0%, #a855f7 100%)',
    glowColor: 'rgba(168, 85, 247, 0.45)',
  },
  {
    key: 'gpio33',
    gpio: 33,
    ledcChannel: 2,
    currentRole: 'Currently mapped: Day White (4 LEDs)',
    accentColor: '#38bdf8',
    fillGradient: 'linear-gradient(90deg, #0369a1 0%, #38bdf8 100%)',
    glowColor: 'rgba(56, 189, 248, 0.45)',
  },
];

const OBSERVATION_OPTIONS = [
  'Not tested yet',
  'Royal Blue',
  'Day White',
  'Actinic UV',
  'Blue + UV (Both)',
  'Nothing / No light',
];

function isFirmwareSupported(version: string | undefined): boolean {
  if (!version) return false;
  const parts = version.split('.').map((n) => parseInt(n, 10) || 0);
  const [maj = 0, min = 0, pat = 0] = parts;
  if (maj > 1) return true;
  if (maj < 1) return false;
  if (min > 3) return true;
  if (min < 3) return false;
  return pat >= 2;
}

export default function PinTestPage() {
  const {
    deviceState,
    isDeviceOnline,
    isSimulated,
    publishPinTest,
    publishMaster,
    publishMode,
  } = useDeviceMqtt();

  const initialPinState: PinTestState = deviceState.pinTest ?? {
    active: false,
    gpio18: 0,
    gpio19: 0,
    gpio32: 0,
    gpio33: 0,
  };

  const [pinValues, setPinValues] = useState<PinTestState>(initialPinState);
  const [soloLevel, setSoloLevel] = useState<number>(25);
  const [observations, setObservations] = useState<Record<PinKey, string>>({
    gpio18: 'Not tested yet',
    gpio19: 'Not tested yet',
    gpio32: 'Not tested yet',
    gpio33: 'Not tested yet',
  });
  const [copied, setCopied] = useState(false);

  const isInteractingRef = useRef(false);
  const graceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastPublishRef = useRef<number>(0);
  const trailingTimerRef = useRef<NodeJS.Timeout | null>(null);
  const latestRef = useRef<PinTestState>(pinValues);

  useEffect(() => {
    latestRef.current = pinValues;
  }, [pinValues]);

  // Sync from device state when not dragging
  useEffect(() => {
    if (!isInteractingRef.current && deviceState.pinTest) {
      setPinValues(deviceState.pinTest);
    }
  }, [deviceState.pinTest]);

  // Load saved observations
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const saved = localStorage.getItem('reef_pin_observations');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed && typeof parsed === 'object') {
            setObservations((prev) => ({ ...prev, ...parsed }));
          }
        }
      } catch {
        // ignore storage errors
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const updateObservation = (key: PinKey, value: string) => {
    setObservations((prev) => {
      const next = { ...prev, [key]: value };
      try {
        localStorage.setItem('reef_pin_observations', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const sendPinTest = (next: PinTestState) => {
    setPinValues(next);
    latestRef.current = next;
    publishPinTest(next);
  };

  const handleSoloPin = (targetKey: PinKey) => {
    const next: PinTestState = {
      active: true,
      gpio18: targetKey === 'gpio18' ? soloLevel : 0,
      gpio19: targetKey === 'gpio19' ? soloLevel : 0,
      gpio32: targetKey === 'gpio32' ? soloLevel : 0,
      gpio33: targetKey === 'gpio33' ? soloLevel : 0,
    };
    sendPinTest(next);
  };

  const handleAllZero = () => {
    sendPinTest({
      active: true,
      gpio18: 0,
      gpio19: 0,
      gpio32: 0,
      gpio33: 0,
    });
  };

  const handleExitPinTest = () => {
    sendPinTest({
      active: false,
      gpio18: 0,
      gpio19: 0,
      gpio32: 0,
      gpio33: 0,
    });
    publishMode('auto');
  };

  const handlePinSliderStart = () => {
    isInteractingRef.current = true;
    if (graceTimerRef.current) clearTimeout(graceTimerRef.current);
  };

  const handlePinSliderChange = (key: PinKey, val: number) => {
    isInteractingRef.current = true;
    if (graceTimerRef.current) clearTimeout(graceTimerRef.current);

    const updated: PinTestState = {
      ...latestRef.current,
      active: true,
      [key]: val,
    };
    setPinValues(updated);
    latestRef.current = updated;

    const now = Date.now();
    if (now - lastPublishRef.current >= 85) {
      lastPublishRef.current = now;
      publishPinTest(updated);
    }

    if (trailingTimerRef.current) clearTimeout(trailingTimerRef.current);
    trailingTimerRef.current = setTimeout(() => {
      publishPinTest(latestRef.current);
    }, 90);
  };

  const handlePinSliderEnd = (key: PinKey, finalVal: number) => {
    if (trailingTimerRef.current) clearTimeout(trailingTimerRef.current);
    const updated: PinTestState = {
      ...latestRef.current,
      active: true,
      [key]: finalVal,
    };
    sendPinTest(updated);

    if (graceTimerRef.current) clearTimeout(graceTimerRef.current);
    graceTimerRef.current = setTimeout(() => {
      isInteractingRef.current = false;
    }, 2000);
  };

  const reportText = PIN_LIST.map(
    (p) => `GPIO ${p.gpio}: ${observations[p.key]}`
  ).join('\n');

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const isMasterOff = deviceState.masterOn === false;
  const fwSupported = isSimulated || isFirmwareSupported(deviceState.firmwareVersion);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Header & Status Card */}
      <div className="card-elevated" style={{ padding: '1.2rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', marginBottom: '0.85rem' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.25rem' }}>
              <Cpu size={15} color="#f59e0b" />
              <span
                style={{
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: pinValues.active ? '#f59e0b' : 'var(--text-muted)',
                }}
              >
                {pinValues.active ? 'PIN DIAGNOSTIC MODE ACTIVE' : 'HARDWARE PIN DIAGNOSTIC'}
              </span>
            </div>
            <h2 style={{ fontSize: '1.12rem', fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>
              Individual GPIO Pin Tester
            </h2>
            <p style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.2rem', lineHeight: 1.45 }}>
              Test each ESP32 LED pin one by one in isolation to see which physical LEDs turn on for GPIO 18, 19, 32, and 33.
            </p>
          </div>
        </div>

        {/* Firmware Version Warning if ESP32 not yet updated to v1.3.2+ */}
        {isDeviceOnline && !fwSupported && (
          <div
            style={{
              padding: '0.75rem 0.85rem',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.6rem',
              marginBottom: '0.85rem',
            }}
          >
            <AlertTriangle size={16} color="#f59e0b" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div style={{ fontSize: '0.73rem', color: '#fcd34d', lineHeight: 1.45 }}>
              ESP32 is currently running firmware <strong>v{deviceState.firmwareVersion || '?'}</strong>. Flash/OTA firmware <strong>v1.3.2</strong> first so the controller accepts individual pin test commands.
            </div>
          </div>
        )}

        {/* Master Power Off Warning */}
        {isMasterOff && (
          <div
            style={{
              padding: '0.75rem 0.85rem',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(244, 63, 94, 0.12)',
              border: '1px solid rgba(244, 63, 94, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              marginBottom: '0.85rem',
            }}
          >
            <div style={{ fontSize: '0.74rem', color: '#fda4af', fontWeight: 600 }}>
              Master Lights Power is currently OFF.
            </div>
            <button
              type="button"
              onClick={() => publishMaster(true)}
              className="btn-pill"
              style={{
                fontSize: '0.7rem',
                padding: '0.3rem 0.65rem',
                color: '#38bdf8',
                borderColor: 'rgba(56, 189, 248, 0.4)',
                background: 'rgba(56, 189, 248, 0.15)',
                display: 'flex',
                alignItems: 'center',
                gap: '0.3rem',
              }}
            >
              <Power size={12} /> Turn ON
            </button>
          </div>
        )}

        {/* Solo Test Power Level Selector + Safety Actions */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.45rem' }}>
            <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
              Solo Test Intensity:
            </span>
            <div style={{ display: 'flex', gap: '0.35rem' }}>
              {[15, 25, 40, 60].map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setSoloLevel(lvl)}
                  className={`btn-pill ${soloLevel === lvl ? 'active' : ''}`}
                  style={{ fontSize: '0.7rem', padding: '0.24rem 0.6rem' }}
                >
                  {lvl}%
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.55rem' }}>
            <button
              type="button"
              onClick={handleAllZero}
              className="btn-secondary"
              style={{
                fontSize: '0.76rem',
                padding: '0.55rem 0.6rem',
                gap: '0.4rem',
                borderColor: 'rgba(244, 63, 94, 0.3)',
                color: '#fda4af',
              }}
              id="btn-pintest-all-zero"
            >
              <PowerOff size={14} />
              <span>All Pins 0%</span>
            </button>

            <button
              type="button"
              onClick={handleExitPinTest}
              className="btn-secondary"
              style={{
                fontSize: '0.76rem',
                padding: '0.55rem 0.6rem',
                gap: '0.4rem',
                borderColor: pinValues.active ? 'rgba(16, 185, 129, 0.4)' : 'var(--border-subtle)',
                color: pinValues.active ? '#34d399' : 'var(--text-secondary)',
              }}
              id="btn-pintest-exit"
            >
              <RotateCcw size={14} />
              <span>Exit to Auto</span>
            </button>
          </div>
        </div>
      </div>

      {/* Quick Solo Test Grid */}
      <div className="card-surface" style={{ padding: '1rem 1.15rem' }}>
        <div style={{ fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: '0.65rem' }}>
          One-Tap Solo Pin Isolation ({soloLevel}%)
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.55rem' }}>
          {PIN_LIST.map((pin) => {
            const val = pinValues[pin.key];
            const isSoloActive =
              pinValues.active &&
              val > 0 &&
              PIN_LIST.every((other) => other.key === pin.key || pinValues[other.key] === 0);

            return (
              <button
                key={pin.key}
                type="button"
                onClick={() => handleSoloPin(pin.key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0.7rem 0.85rem',
                  borderRadius: 'var(--radius-md)',
                  background: isSoloActive ? `${pin.accentColor}22` : 'var(--bg-surface)',
                  border: `1px solid ${isSoloActive ? pin.accentColor : 'var(--border-subtle)'}`,
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                }}
                id={`btn-solo-${pin.key}`}
              >
                <div style={{ textAlign: 'left' }}>
                  <div style={{ fontSize: '0.84rem', fontWeight: 800, fontFamily: 'monospace', color: isSoloActive ? '#ffffff' : pin.accentColor }}>
                    GPIO {pin.gpio}
                  </div>
                  <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>
                    {isSoloActive ? `ON (${Math.round(val)}%)` : `Test only ${pin.gpio}`}
                  </div>
                </div>
                <Zap size={16} color={isSoloActive ? pin.accentColor : 'var(--text-dim)'} />
              </button>
            );
          })}
        </div>
      </div>

      {/* Individual GPIO Sliders + Observation Log */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
        {PIN_LIST.map((pin) => {
          const val = pinValues[pin.key];

          return (
            <div key={pin.key} className="card-surface" style={{ padding: '1rem 1.1rem', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <span
                      style={{
                        fontSize: '0.82rem',
                        fontWeight: 800,
                        fontFamily: 'monospace',
                        color: pin.accentColor,
                      }}
                    >
                      GPIO {pin.gpio}
                    </span>
                    <span
                      style={{
                        fontSize: '0.64rem',
                        fontWeight: 700,
                        padding: '0.12rem 0.4rem',
                        borderRadius: 'var(--radius-full)',
                        background: 'rgba(255, 255, 255, 0.06)',
                        color: 'var(--text-muted)',
                        fontFamily: 'monospace',
                      }}
                    >
                      LEDC Ch {pin.ledcChannel}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.69rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                    {pin.currentRole}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <button
                    type="button"
                    onClick={() => handleSoloPin(pin.key)}
                    className="btn-pill"
                    style={{
                      fontSize: '0.68rem',
                      padding: '0.24rem 0.55rem',
                      color: pin.accentColor,
                      borderColor: `${pin.accentColor}55`,
                    }}
                  >
                    Solo {soloLevel}%
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePinSliderEnd(pin.key, 0)}
                    className="btn-pill"
                    style={{ fontSize: '0.68rem', padding: '0.24rem 0.5rem' }}
                  >
                    0%
                  </button>
                </div>
              </div>

              <AppleControlSlider
                label={`GPIO ${pin.gpio}`}
                sublabel={pinValues.active && val > 0 ? 'Active Raw Pin Output' : 'Idle (0%)'}
                value={val}
                onChange={(v) => handlePinSliderChange(pin.key, v)}
                onDragStart={handlePinSliderStart}
                onDragEnd={(v) => handlePinSliderEnd(pin.key, v)}
                icon={<Cpu size={16} strokeWidth={2.3} />}
                accentColor={pin.accentColor}
                fillGradient={pin.fillGradient}
                glowColor={pin.glowColor}
                id={`slider-pin-${pin.gpio}`}
                maxAllowed={100}
                safetyThreshold={undefined}
              />

              {/* Observation Picker */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', paddingTop: '0.15rem' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.35rem', whiteSpace: 'nowrap' }}>
                  <Eye size={13} color={pin.accentColor} /> Observed LED:
                </span>
                <select
                  value={observations[pin.key]}
                  onChange={(e) => updateObservation(pin.key, e.target.value)}
                  style={{
                    flex: 1,
                    fontSize: '0.74rem',
                    padding: '0.35rem 0.5rem',
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(255, 255, 255, 0.05)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                  id={`obs-${pin.key}`}
                >
                  {OBSERVATION_OPTIONS.map((opt) => (
                    <option key={opt} value={opt} style={{ background: '#121216', color: '#f4f4f6' }}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pin Mapping Findings Summary */}
      <div className="card-surface" style={{ padding: '1.1rem 1.2rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
          <span style={{ fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
            Pin Mapping Report
          </span>
          <button
            type="button"
            onClick={handleCopyReport}
            className="btn-pill"
            style={{
              fontSize: '0.7rem',
              padding: '0.26rem 0.65rem',
              display: 'flex',
              alignItems: 'center',
              gap: '0.3rem',
              color: copied ? '#10b981' : '#38bdf8',
              borderColor: copied ? 'rgba(16, 185, 129, 0.4)' : 'rgba(56, 189, 248, 0.35)',
            }}
            id="btn-copy-pin-report"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? 'Copied' : 'Copy Report'}</span>
          </button>
        </div>

        <pre
          style={{
            margin: 0,
            padding: '0.75rem',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(0, 0, 0, 0.35)',
            border: '1px solid var(--border-subtle)',
            fontSize: '0.74rem',
            fontFamily: 'monospace',
            color: 'var(--text-primary)',
            lineHeight: 1.6,
            whiteSpace: 'pre-wrap',
          }}
        >
          {reportText}
        </pre>
      </div>
    </div>
  );
}
