/**
 * Frequency Manager
 * Handles frequency capping using localStorage
 */

const STORAGE_KEY = 'contexthub_placement_caps';
const SESSION_STORAGE_KEY = 'contexthub_placement_session_caps';
const DAY_MS = 24 * 60 * 60 * 1000;
// Each period starts with the first view and ends after its duration
const PERIODS = [
  { name: 'daily', limit: 'dailyLimit', duration: DAY_MS },
  { name: 'weekly', limit: 'weeklyLimit', duration: 7 * DAY_MS },
  { name: 'monthly', limit: 'monthlyLimit', duration: 30 * DAY_MS },
  { name: 'total', limit: 'totalLimit', duration: null }
];
const HAS_LOCAL_STORAGE = typeof localStorage !== 'undefined';

class FrequencyManager {
  constructor() {
    this.sessionCaps = this.loadSessionCaps();
    this.loadFromStorage();
  }

  /**
   * Session caps live in sessionStorage, so they survive page navigations
   */
  loadSessionCaps() {
    try {
      return new Map(Object.entries(JSON.parse(sessionStorage.getItem(SESSION_STORAGE_KEY)) || {}));
    } catch {
      return new Map();
    }
  }

  saveSessionCaps() {
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(Object.fromEntries(this.sessionCaps)));
    } catch {
      // No storage: the caps last until the page is closed
    }
  }

  /**
   * Load caps from localStorage
   */
  loadFromStorage() {
    if (!HAS_LOCAL_STORAGE) {
      this.caps = {};
      return;
    }

    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const data = JSON.parse(stored);
        this.caps = data;
        
        // Clean expired caps
        this.cleanExpired();
      } else {
        this.caps = {};
      }
    } catch (error) {
      console.error('Failed to load frequency caps:', error);
      this.caps = {};
    }
  }

  /**
   * Save caps to localStorage
   */
  saveToStorage() {
    if (!HAS_LOCAL_STORAGE) {
      return;
    }

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.caps));
    } catch (error) {
      console.error('Failed to save frequency caps:', error);
    }
  }

  /**
   * Clean expired caps
   */
  cleanExpired() {
    const now = Date.now();
    let changed = false;

    Object.keys(this.caps).forEach(key => {
      const cap = this.caps[key];
      if (cap.expiresAt && cap.expiresAt < now) {
        delete this.caps[key];
        changed = true;
      }
    });

    if (changed) {
      this.saveToStorage();
    }
  }

  /**
   * Get cap key
   */
  getCapKey(placementId, experienceId, capKey = null) {
    if (capKey) {
      return `${placementId}_${capKey}`;
    }
    return `${placementId}_${experienceId}`;
  }

  /**
   * Check if placement is capped
   */
  isCapped({ placementId, experienceId, capKey, sessionLimit, ...limits }) {
    const key = this.getCapKey(placementId, experienceId, capKey);

    if (sessionLimit && (this.sessionCaps.get(key) || 0) >= sessionLimit) {
      return true;
    }

    const now = Date.now();
    return PERIODS.some(({ name, limit }) => {
      const cap = this.caps[`${key}_${name}`];
      if (!limits[limit] || !cap || (cap.expiresAt && cap.expiresAt <= now)) return false;
      return cap.count >= limits[limit];
    });
  }

  /**
   * Increment cap counter
   */
  increment({ placementId, experienceId, capKey, sessionLimit, ...limits }) {
    const key = this.getCapKey(placementId, experienceId, capKey);
    const now = Date.now();

    if (sessionLimit) {
      this.sessionCaps.set(key, (this.sessionCaps.get(key) || 0) + 1);
      this.saveSessionCaps();
    }

    PERIODS.forEach(({ name, limit, duration }) => {
      if (!limits[limit]) return;
      const saved = this.caps[`${key}_${name}`];
      const running = saved && !(saved.expiresAt && saved.expiresAt <= now);
      const cap = running ? saved : { count: 0, ...(duration ? { expiresAt: now + duration } : {}) };
      cap.count++;
      this.caps[`${key}_${name}`] = cap;
    });

    this.saveToStorage();
  }

  /**
   * Reset caps for a placement
   */
  reset({ placementId, experienceId, capKey }) {
    const key = this.getCapKey(placementId, experienceId, capKey);
    
    // Reset session
    this.sessionCaps.delete(key);
    
    PERIODS.forEach(({ name }) => delete this.caps[`${key}_${name}`]);
    this.saveSessionCaps();
    
    this.saveToStorage();
  }

  /**
   * Clear all caps
   */
  clearAll() {
    this.sessionCaps.clear();
    this.saveSessionCaps();
    this.caps = {};
    this.saveToStorage();
  }
}

// Singleton instance
const frequencyManager = new FrequencyManager();

export default frequencyManager;
