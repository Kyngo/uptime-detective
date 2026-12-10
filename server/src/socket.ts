import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { authenticateToken } from './middleware/auth.js';
import type { ServerToClientEvents, ClientToServerEvents } from '@uptime-detective/shared';

let io: Server<ClientToServerEvents, ServerToClientEvents> | null = null;

export function setupSocketIO(httpServer: HttpServer): Server<ClientToServerEvents, ServerToClientEvents> {
  io = new Server(httpServer, {
    cors: {
      origin: process.env.NODE_ENV === 'production' ? false : 'http://localhost:5173',
      credentials: true,
    },
  });

  io.use((socket, next) => {
    const { token } = socket.handshake.auth;
    if (typeof token !== 'string' || !token || !authenticateToken(token)) {
      next(new Error('Unauthorized'));
      return;
    }
    next();
  });

  io.on('connection', (socket: Socket) => {
    console.log(`[socket] Client connected: ${socket.id}`);

    socket.on('subscribe:monitor', (monitorId: number) => {
      socket.join(`monitor:${monitorId}`);
    });

    socket.on('unsubscribe:monitor', (monitorId: number) => {
      socket.leave(`monitor:${monitorId}`);
    });

    const revalidate = setInterval(() => {
      if (!authenticateToken(socket.handshake.auth.token)) socket.disconnect(true);
    }, 15_000);
    revalidate.unref();

    socket.on('disconnect', () => {
      clearInterval(revalidate);
      console.log(`[socket] Client disconnected: ${socket.id}`);
    });
  });

  return io;
}

export function getIO(): Server<ClientToServerEvents, ServerToClientEvents> {
  if (!io) throw new Error('Socket.IO not initialized');
  return io;
}

/** Drop established connections as soon as their credential is revoked. */
export function disconnectInvalidSockets(): void {
  if (!io) return;
  for (const socket of io.sockets.sockets.values()) {
    if (!authenticateToken(socket.handshake.auth.token)) socket.disconnect(true);
  }
}
