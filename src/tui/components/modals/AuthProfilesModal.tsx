import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { ServerConfig, SessionUser } from '../../../api/types.js';
import { loadConfig, setActiveProfile } from '../../../config/store.js';
import type { ResolvedConnection } from '../../../config/types.js';
import { buildOAuthLoginUrl, openExternalUrl } from '../../../cli/oidc.js';
import { useMouse } from '../../utils/useMouse.js';
import { ModalFrame } from './ModalFrame.js';

export interface AuthProfilesModalProps {
  client: OpenWebUIClient;
  connection: ResolvedConnection;
  user: SessionUser | null;
  width: number;
  height: number;
  originX?: number;
  originY?: number;
  onOpenLogin: () => void;
  onLogout: () => void;
  onClose: () => void;
}

export function AuthProfilesModal({
  client,
  connection,
  user,
  width,
  height,
  originX = 1,
  originY = 1,
  onOpenLogin,
  onLogout,
  onClose,
}: AuthProfilesModalProps): React.JSX.Element {
  const [profiles, setProfiles] = useState<string[]>([]);
  const [activeProfile, setActive] = useState(connection.profileName);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [idx, setIdx] = useState(0);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    void loadConfig().then((cfg) => {
      setProfiles(Object.keys(cfg.profiles));
      setActive(cfg.activeProfile);
    });
    void client.getConfig().then(setServerConfig).catch(() => {});
  }, [client]);

  const providers = serverConfig?.oauth?.providers
    ? Object.keys(serverConfig.oauth.providers)
    : [];

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow) {
      setIdx((i) => Math.max(0, i - 1));
    } else if (key.downArrow) {
      setIdx((i) => Math.min(Math.max(0, profiles.length - 1), i + 1));
    } else if (key.return && profiles[idx]) {
      const target = profiles[idx]!;
      void setActiveProfile(target).then(() => {
        setActive(target);
        setStatus(`Default profile switched to "${target}" (restart owcli to reconnect)`);
      });
    } else if (input === 'l') {
      onClose();
      onOpenLogin();
    } else if (input === 'x') {
      onClose();
      onLogout();
    } else if (input === 'o' && providers.length > 0) {
      const url = buildOAuthLoginUrl(connection.url, providers[0]!);
      openExternalUrl(url);
      setStatus(`Opened OIDC login URL: ${url}`);
    }
  });

  useMouse((evt) => {
    const inside =
      evt.x >= originX &&
      evt.x < originX + width &&
      evt.y >= originY &&
      evt.y < originY + height;
    if (!inside) {
      if (evt.action === 'press' && evt.button === 0) onClose();
      return;
    }
    if (evt.action === 'wheel_up') {
      setIdx((i) => Math.max(0, i - 1));
    } else if (evt.action === 'wheel_down') {
      setIdx((i) => Math.min(Math.max(0, profiles.length - 1), i + 1));
    } else if (evt.action === 'press' && evt.button === 0) {
      const contentY = evt.y - originY - 4;
      const listStart = providers.length > 0 ? 5 : 4;
      const pIdx = contentY - listStart;
      if (pIdx >= 0 && pIdx < profiles.length) {
        const target = profiles[pIdx]!;
        setIdx(pIdx);
        void setActiveProfile(target).then(() => {
          setActive(target);
          setStatus(`Default profile switched to "${target}" (restart owcli to reconnect)`);
        });
      }
    }
  });

  return (
    <ModalFrame
      title="Account & Profiles"
      footer="Enter/Click: set default  l: login/switch  x: logout  o: open OIDC  Esc: close"
      width={width}
      height={height}
    >
      <Text>
        Server: <Text color="cyan">{connection.url}</Text>
      </Text>
      <Text>
        User:   <Text color="green">{user ? `${user.name} <${user.email}> (${user.role})` : 'unknown'}</Text>
      </Text>
      {providers.length > 0 && (
        <Text>
          OIDC/OAuth providers: <Text color="yellow">{providers.join(', ')}</Text>
        </Text>
      )}

      <Box marginTop={1} flexDirection="column">
        <Text bold>Saved Profiles</Text>
        {profiles.length === 0 ? (
          <Text dimColor>Using environment configuration. Run `owcli auth login` to save a profile.</Text>
        ) : (
          profiles.map((name, i) => (
            <Text key={name} inverse={i === idx} color={name === activeProfile ? 'green' : undefined}>
              {name === activeProfile ? '* ' : '  '}
              {name}
            </Text>
          ))
        )}
      </Box>

      {status && (
        <Box marginTop={1}>
          <Text color="yellow">{status}</Text>
        </Box>
      )}
    </ModalFrame>
  );
}
