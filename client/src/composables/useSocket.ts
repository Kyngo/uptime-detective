import { ref } from 'vue';
import { io, Socket } from 'socket.io-client';
import type { ServerToClientEvents, ClientToServerEvents } from '@uptime-detective/shared';

let socket: Socket<ServerToClientEvents, ClientToServerEvents> | null = null;

const connected = ref(false);

export function disconnectSocket(): void {
  socket?.disconnect();
  socket = null;
  connected.value = false;
}

export function useSocket() {

  function connect(): Socket<ServerToClientEvents, ClientToServerEvents> {
    if (socket) return socket;

    const url = import.meta.env.PROD ? window.location.origin : 'http://localhost:3300';
    socket = io(url, {
      transports: ['websocket', 'polling'],
      auth: (callback) => callback({ token: localStorage.getItem('token') }),
    });

    socket.on('connect', () => {
      connected.value = true;
    });

    socket.on('disconnect', () => {
      connected.value = false;
    });

    return socket;
  }

  function getSocket(): Socket<ServerToClientEvents, ClientToServerEvents> {
    if (!socket) return connect();
    return socket;
  }

  return { connected, connect, getSocket };
}
