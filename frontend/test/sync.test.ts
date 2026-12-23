import { describe, expect, it } from 'vitest';
import { ClockSync, evaluateDriftAction } from '../src/sync/SyncController';
import { mapTouchToVisual, parseWebVtt } from '../src/player/PlayerEngine';

describe('SyncController drift convergence & clock offset', () => {
  it('applies 3-tier drift convergence (<0.3s noop, 0.3~1.5s rate adjust, >1.5s hard seek)', () => {
    // Small drift < 0.3s -> ignore
    const noop = evaluateDriftAction(100.18, 100.0, 1.0);
    expect(noop.kind).toBe('noop');

    // Behind by 0.7s -> speed up to 1.05x
    const speedUp = evaluateDriftAction(100.7, 100.0, 1.0);
    expect(speedUp.kind).toBe('rate');
    expect(speedUp.targetRate).toBe(1.05);

    // Ahead by 0.8s -> slow down to 0.95x
    const slowDown = evaluateDriftAction(100.0, 100.8, 1.0);
    expect(slowDown.kind).toBe('rate');
    expect(slowDown.targetRate).toBe(0.95);

    // Hysteresis: settles back to 1.0x once within 0.12s
    const settle = evaluateDriftAction(100.05, 100.0, 1.05);
    expect(settle.kind).toBe('rate');
    expect(settle.targetRate).toBe(1.0);

    // Large drift > 1.5s -> hard seek
    const seek = evaluateDriftAction(120.0, 117.5, 1.0);
    expect(seek.kind).toBe('seek');
    expect(seek.targetTimeSec).toBe(120.0);
  });

  it('picks minimum-RTT sample for NTP clock offset estimation', () => {
    const clock = new ClockSync();
    // High jitter sample: RTT=400ms
    clock.recordPong(1000, 1700, 1400);
    expect(clock.getRttMs()).toBe(400);

    // Clean sample: RTT=40ms, true offset = +500ms
    clock.recordPong(2000, 2520, 2040);
    expect(clock.getRttMs()).toBe(40);
    expect(clock.getOffsetMs()).toBe(500);
    expect(clock.serverNowMs(3000)).toBe(3500);
  });

  it('parses WebVTT cues with CJK text cleanly', () => {
    const vtt = [
      'WEBVTT',
      '',
      '1',
      '00:01:02.500 --> 00:01:05.000',
      '<i>你好，私人电影院</i>',
      '第二行字幕',
    ].join('\n');
    const cues = parseWebVtt(vtt);
    expect(cues).toHaveLength(1);
    expect(cues[0].startSec).toBe(62.5);
    expect(cues[0].endSec).toBe(65);
    expect(cues[0].text).toBe('你好，私人电影院\n第二行字幕');
  });

  it('maps touch gestures cleanly in both normal and 90-deg rotated landscape modes', () => {
    // Normal landscape: 1000x500, swipe right on left half
    const normal = mapTouchToVisual(200, 300, 320, 260, 1000, 500, false);
    expect(normal.visualDx).toBe(120);
    expect(normal.visualDy).toBe(-40);
    expect(normal.startFracX).toBeCloseTo(0.2);
    expect(normal.visualWidth).toBe(1000);
    expect(normal.visualHeight).toBe(500);

    // Rotated 90° clockwise on 400x800 portrait phone:
    // Top of phone (y=160/800=0.2) is visual left (brightness side).
    // Moving finger right (x: 100 -> 200) is moving visually UP (visualDy = -100).
    // Moving finger down (y: 160 -> 300) is moving visually RIGHT (visualDx = +140).
    const rotated = mapTouchToVisual(100, 160, 200, 300, 400, 800, true);
    expect(rotated.visualDx).toBe(140);
    expect(rotated.visualDy).toBe(-100);
    expect(rotated.startFracX).toBeCloseTo(0.2);
    expect(rotated.visualWidth).toBe(800);
    expect(rotated.visualHeight).toBe(400);
  });
});
