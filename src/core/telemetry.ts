import type { EventRecord, TelemetryFrame, WorkflowStatus } from './types';

export class TelemetryBroadcaster {
  // Elysia passes a fresh ElysiaWS wrapper to `open` and `close` for the same
  // connection. Key by the stable per-connection socket id so removing a
  // closed socket (and broadcast failure eviction) actually matches the entry
  // added at open time.
  private sockets = new Map<unknown, any>();

  private socketKey(ws: any): unknown {
    return typeof ws?.id === 'string' ? ws.id : ws;
  }

  addSocket(ws: any) {
    this.sockets.set(this.socketKey(ws), ws);
  }

  removeSocket(ws: any) {
    this.sockets.delete(this.socketKey(ws));
  }

  getSocketCount(): number {
    return this.sockets.size;
  }

  broadcast(frame: TelemetryFrame) {
    const payload = JSON.stringify({
      type: 'TELEMETRY_FRAME',
      data: frame,
    });

    for (const [key, ws] of this.sockets) {
      try {
        ws.send(payload);
      } catch {
        this.sockets.delete(key);
      }
    }
  }

  broadcastEvent(event: EventRecord) {
    const payload = JSON.stringify({
      type: 'EVENT_RECORD',
      data: event,
    });

    for (const [key, ws] of this.sockets) {
      try {
        ws.send(payload);
      } catch {
        this.sockets.delete(key);
      }
    }
  }

  broadcastStatusChange(executionId: string, status: WorkflowStatus) {
    const payload = JSON.stringify({
      type: 'WORKFLOW_STATUS_CHANGED',
      data: { executionId, status },
    });

    for (const [key, ws] of this.sockets) {
      try {
        ws.send(payload);
      } catch {
        this.sockets.delete(key);
      }
    }
  }
}

export const telemetryBroadcaster = new TelemetryBroadcaster();
