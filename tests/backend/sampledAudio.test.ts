import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SampledAudio } from '../../src/audio/sampledAudio.ts';

class FakeAudio {
  paused = true;
  blocked = false;
  playCount = 0;
  currentTime = 0;
  loop = false;
  volume = 1;
  playbackRate = 1;

  async play() {
    this.playCount++;
    if (this.blocked) throw new Error('Autoplay blocked');
    this.paused = false;
  }

  pause() {
    this.paused = true;
  }
}

function createAudioHarness() {
  const clips = new Map<string, FakeAudio>();
  const audio = new SampledAudio((src) => {
    const clip = new FakeAudio();
    clips.set(decodeURIComponent(src.slice('/sfx/'.length)), clip);
    return clip as unknown as HTMLAudioElement;
  });
  return { audio, clips };
}

describe('sampled game audio', () => {
  it('speeds up Quizman without restarting it and switches to victory music', () => {
    const { audio, clips } = createAudioHarness();
    audio.setMusic('game', 1);
    const game = clips.get('Quizman.mp3')!;
    assert.equal(game.loop, true);
    assert.equal(game.playbackRate, 1);
    game.currentTime = 12;
    audio.setMusic('game', 2);
    assert.equal(game.playbackRate, 1.05);
    audio.setMusic('game', 30);
    assert.equal(game.playbackRate, 2);
    assert.equal(game.playCount, 1);
    assert.equal(game.currentTime, 12);

    audio.setMusic('victory');
    const victory = clips.get('考え中なのです.mp3')!;
    assert.equal(game.paused, true);
    assert.equal(game.currentTime, 0);
    assert.equal(victory.paused, false);
    audio.setMusic(null);
    assert.equal(victory.paused, true);
    audio.setMusic('game', 1);
    assert.equal(game.playbackRate, 1);
  });

  it('plays each kettle warning once until the turn ends, with boiling at 70%', () => {
    const { audio, clips } = createAudioHarness();
    audio.setTurnWarning(true);
    audio.setTurnWarning(true);
    const boiling = clips.get('boiling_water.mp3')!;
    const whistle = clips.get('whistling_kettle.mp3')!;
    assert.equal(boiling.volume, 0.7);
    assert.equal(boiling.playCount, 1);
    assert.equal(whistle.playCount, 1);
    audio.setTurnWarning(false);
    assert.equal(boiling.paused, true);
    assert.equal(whistle.paused, true);
    audio.setTurnWarning(true);
    assert.equal(whistle.playCount, 2);
  });

  it('plays hover audio and keeps select and transition from playing together', () => {
    const { audio, clips } = createAudioHarness();
    audio.playUi('hover');
    assert.equal(clips.get('ui_hover.mp3')?.playCount, 1);
    audio.playUi('select');
    const select = clips.get('select.mp3')!;
    audio.playUi('transition');
    assert.equal(select.paused, true);
    audio.playUi('select');
    assert.equal(select.playCount, 1);
    clips.get('Transition.mp3')!.paused = true;
    audio.playUi('select');
    assert.equal(select.playCount, 2);
  });

  it('honors mute and can retry music blocked by browser autoplay', async () => {
    const track = new FakeAudio();
    track.blocked = true;
    const audio = new SampledAudio(() => track as unknown as HTMLAudioElement);
    audio.setMusic('game');
    await Promise.resolve();
    assert.equal(track.paused, true);
    track.blocked = false;
    audio.resumeMusic();
    assert.equal(track.paused, false);
    track.currentTime = 9;
    audio.setMuted(true);
    audio.resumeMusic();
    assert.equal(track.paused, true);
    audio.setMuted(false);
    assert.equal(track.paused, false);
    assert.equal(track.currentTime, 9);
  });
});