
import { useEffect, useRef } from "react";
import { useAuth } from "../context/AuthContext";

export function useLiveStream(onEvent) {
  const auth = useAuth();
  const token = auth ? auth.token : null;
  const onEventRef = useRef(onEvent);

  // Keep the latest callback without restarting the connection.
  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    const activeToken = token || localStorage.getItem("td_token");
    if (!activeToken) return;

    let eventSource = null;
    let reconnectTimer = null;
    let stopped = false;

    function connect() {
      if (stopped) return;

      const streamUrl =
        `/api/v1/ui/stream?token=${encodeURIComponent(activeToken)}`;

      eventSource = new EventSource(streamUrl);

      eventSource.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed && onEventRef.current) {
            onEventRef.current(parsed);
          }
        } catch {
          // Ignore non-JSON heartbeat messages.
        }
      };

      eventSource.onerror = () => {
        if (eventSource) {
          eventSource.close();
          eventSource = null;
        }

        if (!stopped && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, 5000);
        }
      };
    }

    connect();

    return () => {
      stopped = true;

      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }

      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };
  }, [token]);
}
