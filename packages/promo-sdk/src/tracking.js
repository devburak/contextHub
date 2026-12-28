import { v4 as uuidv4 } from 'uuid';

/**
 * Tracking Utilities
 * Client-side event tracking with batching and offline queue
 */

const MAX_BATCH_SIZE = 100;
const MAX_QUEUE_SIZE = 500;

class PlacementTracker {
  constructor(options = {}) {
    this.apiUrl = options.apiUrl || '/api/public/placements';
    this.tenantId = options.tenantId;
    this.apiKey = options.apiKey;
    this.batchSize = options.batchSize || 10;
    this.flushInterval = options.flushInterval || 5000; // 5 seconds
    this.queue = [];
    this.sessionId = this.getOrCreateSessionId();
    this.userKey = options.userKey || null;
    
    // Auto-flush
    if (typeof window !== 'undefined') {
      this.startAutoFlush();
      this.setupBeforeUnload();
    }
  }

  getHeaders(extra = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...extra
    };

    if (this.tenantId) {
      headers['X-Tenant-ID'] = this.tenantId;
    }

    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    return headers;
  }

  /**
   * Get or create session ID
   */
  getOrCreateSessionId() {
    if (typeof window === 'undefined') return null;
    
    const key = 'contexthub_session_id';
    let sessionId = sessionStorage.getItem(key);
    
    if (!sessionId) {
      sessionId = uuidv4();
      sessionStorage.setItem(key, sessionId);
    }
    
    return sessionId;
  }

  /**
   * Start auto-flush timer
   */
  startAutoFlush() {
    this.flushTimer = setInterval(() => {
      this.flush();
    }, this.flushInterval);
  }

  /**
   * Setup beforeunload handler to flush queue
   */
  setupBeforeUnload() {
    window.addEventListener('beforeunload', () => {
      this.flush(true); // Synchronous flush
    });
  }

  /**
   * Get device info
   */
  getDeviceInfo() {
    if (typeof window === 'undefined') return {};
    
    const ua = navigator.userAgent;
    let device = 'desktop';
    
    if (/mobile/i.test(ua)) device = 'mobile';
    else if (/tablet|ipad/i.test(ua)) device = 'tablet';
    
    // Simple browser detection
    let browser = 'unknown';
    if (ua.includes('Chrome')) browser = 'chrome';
    else if (ua.includes('Safari')) browser = 'safari';
    else if (ua.includes('Firefox')) browser = 'firefox';
    else if (ua.includes('Edge')) browser = 'edge';
    
    return {
      device,
      browser,
      userAgent: ua,
      screenSize: `${window.screen.width}x${window.screen.height}`,
      viewport: `${window.innerWidth}x${window.innerHeight}`
    };
  }

  /**
   * Context every decision request needs
   */
  getDecisionContext(context = {}) {
    return {
      sessionId: this.sessionId,
      ...(this.userKey ? { userKey: this.userKey } : {}),
      ...context,
      path: window.location.pathname,
      referrer: document.referrer,
      ...this.getDeviceInfo()
    };
  }

  /**
   * Track an event
   */
  track({ type, placementId, experienceId, context = {}, ...eventFields }) {
    if (!placementId) {
      console.error('placementId is required for tracking');
      return;
    }

    const event = {
      type,
      placementId,
      experienceId,
      sessionId: this.sessionId,
      userKey: this.userKey || undefined, // the API rejects null
      timestamp: new Date().toISOString(),
      path: typeof window !== 'undefined' ? window.location.pathname : null,
      referrer: typeof document !== 'undefined' ? document.referrer : null,
      ...this.getDeviceInfo(),
      ...eventFields,
      ...context
    };

    this.queue.push(event);
    if (this.queue.length > MAX_QUEUE_SIZE) this.queue.shift();

    // Auto-flush if batch size reached
    if (this.queue.length >= this.batchSize) {
      this.flush();
    }
  }

  /**
   * Track impression
   */
  trackImpression({ placementId, experienceId, decisionId, context }) {
    this.track({
      type: 'impression',
      placementId,
      experienceId,
      trackingId: decisionId,
      context
    });
  }

  /**
   * Track view (when placement becomes visible)
   */
  trackView({ placementId, experienceId, decisionId, context }) {
    this.track({
      type: 'view',
      placementId,
      experienceId,
      trackingId: decisionId,
      context
    });
  }

  /**
   * Track click
   */
  trackClick({ placementId, experienceId, decisionId, target, context }) {
    this.track({
      type: 'click',
      placementId,
      experienceId,
      trackingId: decisionId,
      clickTarget: target,
      context
    });
  }

  /**
   * Track conversion
   */
  trackConversion({ placementId, experienceId, decisionId, goalId, value, metadata, context }) {
    this.track({
      type: 'conversion',
      placementId,
      experienceId,
      trackingId: decisionId,
      conversionGoal: goalId,
      conversionValue: value,
      metadata,
      context
    });
  }

  /**
   * Track close
   */
  trackClose({ placementId, experienceId, decisionId, duration, context }) {
    this.track({
      type: 'close',
      placementId,
      experienceId,
      trackingId: decisionId,
      duration,
      context
    });
  }

  /**
   * Track dismissal
   */
  trackDismissal({ placementId, experienceId, decisionId, reason, context }) {
    this.track({
      type: 'dismiss',
      placementId,
      experienceId,
      trackingId: decisionId,
      metadata: { reason },
      context
    });
  }

  /**
   * Track form submit
   */
  trackSubmit({ placementId, experienceId, decisionId, formData, context }) {
    this.track({
      type: 'submit',
      placementId,
      experienceId,
      trackingId: decisionId,
      formData,
      context
    });
  }

  /**
   * Track error
   */
  trackError({ placementId, experienceId, decisionId, error, context }) {
    this.track({
      type: 'error',
      placementId,
      experienceId,
      trackingId: decisionId,
      error: {
        message: error?.message || String(error),
        stack: error?.stack
      },
      context
    });
  }

  /**
   * Flush queue to server
   */
  async flush(sync = false) {
    if (this.queue.length === 0) return;

    // The API accepts at most 100 events per request
    const events = this.queue.splice(0, MAX_BATCH_SIZE);

    const url = `${this.apiUrl}/events/batch`;
    const payload = { events };

    try {
      // keepalive lets the request finish while the page unloads. sendBeacon
      // cannot carry the tenant header, so the API would refuse it.
      const response = await fetch(url, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
        keepalive: sync
      });
      if (response.status === 429 || response.status >= 500) {
        throw new Error(`Event API answered ${response.status}`);
      }
      if (!response.ok) {
        // Retrying a refused payload would block the queue
        console.error(`Placement events were refused: ${response.status}`);
      }
    } catch (error) {
      console.error('Failed to flush events:', error);
      // Re-add to queue on failure
      this.queue.unshift(...events);
    }
  }

  /**
   * Destroy tracker
   */
  destroy() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }
    this.flush(true);
  }
}

// Export singleton
let defaultTracker = null;

export function initTracker(options) {
  defaultTracker = new PlacementTracker(options);
  return defaultTracker;
}

export function getTracker() {
  if (!defaultTracker) {
    console.warn('Tracker not initialized. Call initTracker() first.');
    defaultTracker = new PlacementTracker();
  }
  return defaultTracker;
}

export { PlacementTracker };
