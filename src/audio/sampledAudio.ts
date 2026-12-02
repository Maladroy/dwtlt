const AUDIO_FILES = {
  game: 'Quizman.mp3',
  victory: '考え中なのです.mp3',
  select: 'select.mp3',
  transition: 'Transition.mp3',
  hover: 'ui_hover.mp3',
  boiling: 'boiling_water.mp3',
  whistle: 'whistling_kettle.mp3',
} as const;

type AudioClip = keyof typeof AUDIO_FILES;
type MusicTrack = 'game' | 'victory';
export const TURN_WARNING_SECONDS = 8;

export class SampledAudio {
  private clips = new Map<AudioClip, HTMLAudioElement>();
  private music: MusicTrack | null = null;
  private warningActive = false;
  private muted = false;

  constructor(private readonly createAudio = (src: string) => new Audio(src)) { }

  private getClip(clip: AudioClip): HTMLAudioElement {
    const existing = this.clips.get(clip);
    if (existing) return existing;
    const audio = this.createAudio(`/sfx/${encodeURIComponent(AUDIO_FILES[clip])}`);
    audio.loop = clip === 'game' || clip === 'victory';
    if (clip === 'boiling') audio.volume = 0.7;
    this.clips.set(clip, audio);
    return audio;
  }

  private stop(clip: AudioClip) {
    const audio = this.clips.get(clip);
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
  }

  private playEffect(clip: AudioClip) {
    const audio = this.getClip(clip);
    audio.currentTime = 0;
    void audio.play().catch(() => { });
  }

  playUi(clip: 'select' | 'transition' | 'hover') {
    if (this.muted) return;
    if (clip === 'transition') this.stop('select');
    if (clip === 'select' && this.clips.get('transition')?.paused === false) return;
    this.playEffect(clip);
  }

  setMusic(track: MusicTrack | null, floor = 1) {
    if (this.music !== track) {
      if (this.music) this.stop(this.music);
      this.music = track;
    }
    if (track === 'game') {
      // First round is normal speed; at most a 100% increase over the original.
      this.getClip(track).playbackRate = 1 + Math.min(1, Math.max(0, floor - 1) * 0.05);
    }
    this.resumeMusic();
  }

  // Retry after a user gesture if the browser blocked autoplay (e.g. on match resume).
  resumeMusic() {
    if (!this.music || this.muted) return;
    const audio = this.getClip(this.music);
    if (audio.paused) void audio.play().catch(() => { });
  }

  setTurnWarning(active: boolean) {
    if (active === this.warningActive) return;
    this.warningActive = active;
    if (active && !this.muted) {
      this.playEffect('boiling');
      this.playEffect('whistle');
    } else {
      this.stop('boiling');
      this.stop('whistle');
    }
  }

  setMuted(muted: boolean) {
    if (muted === this.muted) return;
    this.muted = muted;
    if (muted) {
      for (const [clip, audio] of this.clips) {
        if (clip === this.music) audio.pause();
        else this.stop(clip);
      }
    } else {
      this.resumeMusic();
      if (this.warningActive) {
        this.playEffect('boiling');
        this.playEffect('whistle');
      }
    }
  }
}