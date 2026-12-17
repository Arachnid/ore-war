// A cut's video address is stamped with the video it serves, so a remade video is never the old one from a cache.
import { describe, expect, it } from 'vitest';
import { videoStampOf, videoUrlOf } from '../src/server/api';

describe('the video address', () => {
  it('carries the stamp of the video file', () => {
    expect(videoStampOf('video/abc/1797000000000.mp4')).toBe('1797000000000');
    expect([videoStampOf('video/abc/old.mp4'), videoStampOf(null), videoStampOf(undefined)]).toEqual([null, null, null]);
    expect(videoUrlOf('abc', 'video/abc/42.mp4')).toBe('/api/matches/abc/video?v=42');
    expect(videoUrlOf('abc', 'elsewhere.webm')).toBe('/api/matches/abc/video');
  });
});
