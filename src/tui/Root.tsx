import React, { useState } from 'react';
import { OpenWebUIClient } from '../api/client.js';
import type { ResolvedConnection } from '../config/types.js';
import { App } from './App.js';
import { LoginScreen } from './components/LoginScreen.js';

export interface RootProps {
  initialConnection: ResolvedConnection | null;
  initialChatId?: string;
  initialModelId?: string;
  initialTemporary?: boolean;
  initialProfile?: string;
  initialUrl?: string;
}

function hasCredentials(conn: ResolvedConnection | null): conn is ResolvedConnection {
  if (!conn) return false;
  return Boolean(conn.token || Object.keys(conn.headers).length > 0);
}

export function Root({
  initialConnection,
  initialChatId,
  initialModelId,
  initialTemporary,
  initialProfile,
  initialUrl,
}: RootProps): React.JSX.Element {
  const [session, setSession] = useState<{
    client: OpenWebUIClient;
    connection: ResolvedConnection;
  } | null>(() => {
    if (!hasCredentials(initialConnection)) {
      return null;
    }
    return {
      client: new OpenWebUIClient({
        url: initialConnection.url,
        token: initialConnection.token,
        headers: initialConnection.headers,
      }),
      connection: initialConnection,
    };
  });

  const [loginError, setLoginError] = useState<string | null>(null);

  if (!session) {
    return (
      <LoginScreen
        initialUrl={initialUrl ?? initialConnection?.url ?? 'http://localhost:3000'}
        initialProfile={initialProfile ?? initialConnection?.profileName ?? 'default'}
        initialError={loginError}
        onAuthenticated={(client, connection) => {
          setLoginError(null);
          setSession({ client, connection });
        }}
      />
    );
  }

  return (
    <App
      client={session.client}
      connection={session.connection}
      initialChatId={initialChatId}
      initialModelId={initialModelId}
      initialTemporary={initialTemporary}
      onSwitchAccount={(errMessage) => {
        setLoginError(errMessage ?? null);
        setSession(null);
      }}
    />
  );
}
