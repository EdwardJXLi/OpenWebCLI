import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { ApiError, OpenWebUIClient } from '../../api/client.js';
import type { ServerConfig, SigninResult } from '../../api/types.js';
import { createClient } from '../../cli/context.js';
import { browserLogin, buildOAuthLoginUrl, extractTokenFromInput, openExternalUrl } from '../../cli/oidc.js';
import { normalizeServerUrl, upsertProfile } from '../../config/store.js';
import type { AuthType, ResolvedConnection, Session } from '../../config/types.js';
import { clipboardEmitter, copyActiveTextSelection } from '../utils/clipboard.js';
import { isSgrMouseInput } from '../utils/mouse.js';
import { useMouse } from '../utils/useMouse.js';
import { useTerminalSize } from '../utils/useTerminalSize.js';
import { TextInput } from './TextInput.js';

export interface LoginScreenProps {
  initialUrl?: string;
  initialProfile?: string;
  initialError?: string | null;
  onAuthenticated: (client: OpenWebUIClient, connection: ResolvedConnection) => void;
  onCancel?: () => void;
}

type Step = 'server' | 'method' | 'credentials' | 'mfa';

type MethodId =
  | 'api_key'
  | 'password'
  | 'oidc'
  | 'ldap'
  | 'signup'
  | 'trusted_header';

interface MethodOption {
  id: MethodId;
  badge: string;
  label: string;
  description: string;
  provider?: string;
}

export function LoginScreen({
  initialUrl = 'http://localhost:3000',
  initialProfile = 'default',
  initialError = null,
  onAuthenticated,
  onCancel,
}: LoginScreenProps): React.JSX.Element {
  const { exit } = useApp();
  const { columns, rows } = useTerminalSize();

  const [step, setStep] = useState<Step>('server');
  const [serverField, setServerField] = useState<0 | 1>(0);
  const [urlInput, setUrlInput] = useState(initialUrl);
  const [profileInput, setProfileInput] = useState(initialProfile);

  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [methodIdx, setMethodIdx] = useState(0);
  const [selectedMethod, setSelectedMethod] = useState<MethodOption | null>(null);

  // Credential inputs
  const [credField, setCredField] = useState<number>(0);
  const [tokenInput, setTokenInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [usernameInput, setUsernameInput] = useState('');
  const [headerNameInput, setHeaderNameInput] = useState('X-User-Email');
  const [headerValueInput, setHeaderValueInput] = useState('');
  const [oidcMode, setOidcMode] = useState<'browser' | 'exchange'>('browser');
  const [browserUrl, setBrowserUrl] = useState('');
  const nativeBrowser = step === 'credentials' && selectedMethod?.id === 'oidc' &&
    oidcMode === 'browser' && serverConfig?.features?.auth_sessions;

  // MFA challenge state
  const [mfaChallenge, setMfaChallenge] = useState<SigninResult>({});
  const [mfaCodeInput, setMfaCodeInput] = useState('');
  const [pendingAuthType, setPendingAuthType] = useState<AuthType>('password');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [info, setInfo] = useState<string | null>(null);
  const [ctrlCPending, setCtrlCPending] = useState(false);

  const clearCtrlCPending = useCallback(() => {
    setCtrlCPending(false);
  }, []);

  const armCtrlCPending = useCallback(() => {
    setCtrlCPending(true);
  }, []);

  useEffect(() => {
    const onCopy = (ok: boolean) => {
      setInfo(ok ? 'Copied selection to clipboard' : 'Clipboard copy unavailable');
    };
    clipboardEmitter.on('copy', onCopy);
    return () => {
      clipboardEmitter.removeListener('copy', onCopy);
    };
  }, []);

  const normalizedUrl = useMemo(
    () => normalizeServerUrl(urlInput || 'http://localhost:3000'),
    [urlInput],
  );

  const methodOptions = useMemo<MethodOption[]>(() => {
    const opts: MethodOption[] = [];
    const providers = serverConfig?.oauth?.providers
      ? Object.entries(serverConfig.oauth.providers)
      : [];

    for (const [key, label] of providers) {
      opts.push({
        id: 'oidc',
        badge: 'OIDC',
        label: `Continue with ${label || key}`,
        description: 'Browser sign-in',
        provider: key,
      });
    }

    if (providers.length === 0) {
      opts.push({
        id: 'oidc',
        badge: 'OIDC',
        label: 'Continue with OIDC / OAuth',
        description: 'Browser SSO sign-in or external OIDC token exchange',
        provider: 'oidc',
      });
    }

    opts.push({
      id: 'api_key',
      badge: 'KEY',
      label: 'API Key or Session Token',
      description: 'Paste an API key (sk-...) from Settings > Account',
    });

    if (!serverConfig?.features || serverConfig.features.enable_login_form !== false) {
      opts.push({
        id: 'password',
        badge: 'PASS',
        label: 'Email & Password',
        description: 'Sign in with your OpenWebUI account credentials',
      });
    }

    if (serverConfig?.features?.enable_ldap) {
      opts.push({
        id: 'ldap',
        badge: 'LDAP',
        label: 'LDAP Directory',
        description: 'Sign in with organization LDAP credentials',
      });
    }

    if (serverConfig?.features?.enable_signup) {
      opts.push({
        id: 'signup',
        badge: 'NEW',
        label: 'Create Account',
        description: 'Register a new user on this OpenWebUI server',
      });
    }

    if (serverConfig?.features?.auth_trusted_header) {
      opts.push({
        id: 'trusted_header',
        badge: 'HDR',
        label: 'Trusted Header Proxy',
        description: 'Authenticate using reverse-proxy headers',
      });
    }

    return opts;
  }, [serverConfig]);

  const safeMethodIdx = Math.min(methodIdx, Math.max(0, methodOptions.length - 1));

  const finalizeLogin = async (
    authType: AuthType,
    result: SigninResult & { session?: Session },
    headers: Record<string, string> = {},
    signal?: AbortSignal,
  ) => {
    let { token, session } = result;
    const client = new OpenWebUIClient({ url: normalizedUrl, token, headers });
    const user = await client.getSessionUser(signal);
    if (serverConfig?.features?.auth_sessions && (authType === 'password' || authType === 'ldap')) {
      ({ token, session } = await client.createSession());
    }
    signal?.throwIfAborted();
    const profileName = profileInput.trim() || 'default';

    const config = await upsertProfile(profileName, {
      url: normalizedUrl,
      token,
      session,
      authType,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      email: user.email || result.email,
      name: user.name || result.name,
    }, { preservePreferences: true });
    const connection = { ...config.profiles[profileName]!, profileName, headers };
    onAuthenticated(createClient(connection), connection);
  };

  useEffect(() => {
    if (!nativeBrowser) return;
    const controller = new AbortController();
    const client = new OpenWebUIClient({ url: normalizedUrl });
    void browserLogin(client, selectedMethod.provider ?? 'oidc', url => {
      setBrowserUrl(url);
      void openExternalUrl(url);
    }, controller.signal).then(result =>
      finalizeLogin('oidc', result, {}, controller.signal),
    ).catch(err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Browser sign-in failed.');
    });
    return () => {
      controller.abort();
      setBrowserUrl('');
    };
  }, [nativeBrowser, normalizedUrl, selectedMethod]);

  const handleServerSubmit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setInfo('Checking OpenWebUI server...');
    try {
      const probe = new OpenWebUIClient({ url: normalizedUrl });
      const [cfg, ver] = await Promise.all([
        probe.getConfig().catch(() => null),
        probe.getVersion().catch(() => null),
      ]);
      setServerConfig(cfg);
      setServerVersion(ver?.version ?? null);
      setMethodIdx(0);
      setStep('method');
      setInfo(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach server');
      setInfo(null);
    } finally {
      setBusy(false);
    }
  };

  const selectMethod = async (option: MethodOption) => {
    setSelectedMethod(option);
    setCredField(0);
    setError(null);
    setInfo(null);
    setStep('credentials');

    setOidcMode('browser');
    if (option.id === 'oidc' && !serverConfig?.features?.auth_sessions) {
      const provider = option.provider ?? 'oidc';
      const loginUrl = buildOAuthLoginUrl(normalizedUrl, provider);
      const opened = await openExternalUrl(loginUrl);
      setInfo(
        opened
          ? `Opened ${loginUrl} in your browser.`
          : `Open ${loginUrl} in your browser to sign in.`,
      );
    }
  };

  const handleSigninResult = async (result: SigninResult, authType: AuthType) => {
    if (result.next_step === 'pending') {
      throw new Error('Account is pending administrator approval.');
    }
    if ((result.next_step === 'mfa' || result.next_step === 'verify') && result.challenge_token) {
      setMfaChallenge(result);
      setPendingAuthType(authType);
      setMfaCodeInput('');
      setStep('mfa');
      return;
    }
    if (!result.token) {
      throw new Error('Server did not return an authentication token.');
    }
    await finalizeLogin(authType, result);
  };

  const handleCredentialsSubmit = async () => {
    if (busy || !selectedMethod) return;
    setBusy(true);
    setError(null);

    try {
      const client = new OpenWebUIClient({ url: normalizedUrl });

      if (selectedMethod.id === 'api_key') {
        const cleanToken = extractTokenFromInput(tokenInput);
        if (!cleanToken) {
          throw new Error('Enter an API key or session token.');
        }
        await finalizeLogin('api_key', { token: cleanToken });
      } else if (selectedMethod.id === 'password') {
        const res = await client.signin(emailInput.trim(), passwordInput);
        await handleSigninResult(res, 'password');
      } else if (selectedMethod.id === 'ldap') {
        const res = await client.ldapSignin(usernameInput.trim(), passwordInput);
        await handleSigninResult(res, 'ldap');
      } else if (selectedMethod.id === 'signup') {
        const res = await client.signup(
          nameInput.trim(),
          emailInput.trim(),
          passwordInput,
        );
        await handleSigninResult(res, 'password');
      } else if (selectedMethod.id === 'trusted_header') {
        const key = headerNameInput.trim();
        const val = headerValueInput.trim();
        if (!key || !val) {
          throw new Error('Provide both header name and header value.');
        }
        await finalizeLogin('trusted_header', {}, { [key]: val });
      } else if (selectedMethod.id === 'oidc') {
        const cleanToken = extractTokenFromInput(tokenInput);
        if (!cleanToken) {
          throw new Error('Paste your session token or API key to finish OIDC login.');
        }
        const provider = selectedMethod.provider ?? 'oidc';
        if (oidcMode === 'exchange') {
          const res = await client.exchangeOAuthToken(provider, cleanToken);
          await handleSigninResult(res, 'oidc');
        } else {
          await finalizeLogin('oidc', { token: cleanToken });
        }
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.detail);
      } else {
        setError(err instanceof Error ? err.message : 'Authentication failed');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleMfaSubmit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const client = new OpenWebUIClient({ url: normalizedUrl });
      const res = await client.verifyMfa(
        mfaChallenge.challenge_token!, mfaCodeInput.trim(), mfaChallenge.next_step === 'verify',
      );
      if (!res.token) {
        throw new Error('MFA verification did not return a token.');
      }
      await finalizeLogin(pendingAuthType, res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid MFA code');
    } finally {
      setBusy(false);
    }
  };

  useInput((input, key) => {
    if (isSgrMouseInput(input) || key.eventType === 'release') {
      return;
    }
    if (key.ctrl && input === 'c') {
      if (copyActiveTextSelection()) {
        clearCtrlCPending();
        return;
      }
      if (ctrlCPending) {
        clearCtrlCPending();
        exit();
      } else {
        armCtrlCPending();
      }
      return;
    }
    if (ctrlCPending) {
      clearCtrlCPending();
    }

    if (busy) return;

    if (key.escape) {
      setError(null);
      setInfo(null);
      if (step === 'mfa') {
        setStep('credentials');
      } else if (step === 'credentials') {
        setStep('method');
      } else if (step === 'method') {
        setStep('server');
      } else if (onCancel) {
        onCancel();
      } else {
        exit();
      }
      return;
    }

    if (step === 'server') {
      if (key.tab || key.upArrow || key.downArrow) {
        setServerField((f) => (f === 0 ? 1 : 0));
      }
      return;
    }

    if (step === 'method') {
      if (key.upArrow || input === 'k') {
        setMethodIdx((i) => Math.max(0, i - 1));
      } else if (key.downArrow || input === 'j') {
        setMethodIdx((i) => Math.min(methodOptions.length - 1, i + 1));
      } else if (key.return && methodOptions[safeMethodIdx]) {
        void selectMethod(methodOptions[safeMethodIdx]!);
      }
      return;
    }

    if (step === 'credentials' && selectedMethod) {
      if (selectedMethod.id === 'oidc' && key.ctrl && input === 'o') {
        if (nativeBrowser) {
          if (browserUrl) void openExternalUrl(browserUrl);
          return;
        }
        const provider = selectedMethod.provider ?? 'oidc';
        const loginUrl = buildOAuthLoginUrl(normalizedUrl, provider);
        void openExternalUrl(loginUrl).then((opened) => {
          setInfo(opened ? `Opened ${loginUrl}` : `Open ${loginUrl} in your browser to sign in.`);
        });
        return;
      }
      if (selectedMethod.id === 'oidc' && key.tab) {
        setError(null);
        setInfo(null);
        setOidcMode((m) => (m === 'browser' ? 'exchange' : 'browser'));
        return;
      }

      const maxFields =
        selectedMethod.id === 'signup'
          ? 3
          : selectedMethod.id === 'password' ||
              selectedMethod.id === 'ldap' ||
              selectedMethod.id === 'trusted_header'
            ? 2
            : 1;

      if (maxFields > 1 && (key.tab || key.upArrow || key.downArrow)) {
        const delta = key.upArrow || (key.tab && key.shift) ? -1 : 1;
        setCredField((f) => (f + delta + maxFields) % maxFields);
      }
    }
  });

  const cardWidth = Math.min(72, Math.max(48, columns - 8));
  const innerWidth = cardWidth - 6;
  const divider = '─'.repeat(Math.max(20, innerWidth));

  useMouse((evt) => {
    if (busy) return;
    if (step === 'method') {
      if (evt.action === 'wheel_up') {
        setMethodIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (evt.action === 'wheel_down') {
        setMethodIdx((i) => Math.min(methodOptions.length - 1, i + 1));
        return;
      }
    }
    if (evt.action === 'press' && evt.button === 0) {
      const cardX = Math.floor((columns - cardWidth) / 2) + 1;
      // Approximate row offset from top of screen based on card height
      const approxCardHeight =
        step === 'server'
          ? 20
          : step === 'method'
            ? 12 + methodOptions.length + 1
            : 18;
      const cardY = Math.floor((rows - approxCardHeight) / 2) + 1;
      const localY = evt.y - cardY;
      if (evt.x < cardX || evt.x >= cardX + cardWidth) return;

      if (step === 'server') {
        // Field 0 around localY 7..10, Field 1 around 12..15
        if (localY >= 7 && localY <= 10) setServerField(0);
        else if (localY >= 12 && localY <= 15) setServerField(1);
      } else if (step === 'method') {
        // Option rows start after header + stepper + prompt (~8 rows from card top)
        let rowCursor = 8;
        for (let i = 0; i < methodOptions.length; i++) {
          const span = i === safeMethodIdx ? 2 : 1;
          if (localY >= rowCursor && localY < rowCursor + span) {
            setMethodIdx(i);
            void selectMethod(methodOptions[i]!);
            return;
          }
          rowCursor += span;
        }
      } else if (step === 'credentials' && selectedMethod) {
        const maxFields =
          selectedMethod.id === 'signup'
            ? 3
            : selectedMethod.id === 'password' ||
                selectedMethod.id === 'ldap' ||
                selectedMethod.id === 'trusted_header'
              ? 2
              : 1;
        if (maxFields > 1) {
          if (localY >= 8 && localY <= 11) setCredField(0);
          else if (localY >= 13 && localY <= 16) setCredField(1);
          else if (maxFields === 3 && localY >= 18 && localY <= 21) setCredField(2);
        }
      }
    }
  });

  const renderField = (
    label: string,
    focused: boolean,
    inputEl: React.ReactNode,
    hint?: string,
  ) => (
    <Box flexDirection="column" width={innerWidth}>
      <Box justifyContent="space-between" width={innerWidth}>
        <Text color={focused ? 'cyan' : 'gray'} bold={focused}>
          {focused ? '› ' : '  '}
          {label}
        </Text>
        {hint && <Text dimColor>{hint}</Text>}
      </Box>
      <Box
        borderStyle="single"
        borderColor={focused ? 'cyan' : 'gray'}
        paddingX={1}
        width={innerWidth}
        height={3}
      >
        {inputEl}
      </Box>
    </Box>
  );

  const step1Done = step !== 'server';
  const step2Done = step === 'credentials' || step === 'mfa';

  return (
    <Box
      width={columns}
      height={rows}
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
    >
      <Box
        flexDirection="column"
        borderStyle="single"
        borderColor="cyan"
        paddingX={2}
        paddingY={1}
        width={cardWidth}
      >
        <Box justifyContent="space-between" width={innerWidth}>
          <Text color="cyan" bold>
            ◆ owcli
          </Text>
          <Text dimColor>OpenWebUI Terminal Client</Text>
        </Box>
        {(serverConfig?.name || serverVersion) && (
          <Box width={innerWidth}>
            <Text color="blue" wrap="truncate-end">
              {serverConfig?.name ?? normalizedUrl}
              {serverVersion ? ` v${serverVersion}` : ''}
            </Text>
          </Box>
        )}

        <Text dimColor>{divider}</Text>

        <Box gap={2} marginY={1} width={innerWidth}>
          <Text
            color={step1Done ? 'green' : step === 'server' ? 'cyan' : 'gray'}
            bold={step === 'server'}
          >
            {step1Done ? '✓' : '1.'} Server
          </Text>
          <Text dimColor>›</Text>
          <Text
            color={step2Done ? 'green' : step === 'method' ? 'cyan' : 'gray'}
            bold={step === 'method'}
          >
            {step2Done ? '✓' : '2.'} Method
          </Text>
          <Text dimColor>›</Text>
          <Text
            color={step === 'credentials' || step === 'mfa' ? 'cyan' : 'gray'}
            bold={step === 'credentials' || step === 'mfa'}
          >
            3. Sign in
          </Text>
        </Box>

        {step === 'server' && (
          <Box flexDirection="column" gap={1} width={innerWidth}>
            {renderField(
              'Server URL',
              serverField === 0,
              <TextInput
                value={urlInput}
                onChange={setUrlInput}
                onSubmit={() => void handleServerSubmit()}
                placeholder="http://localhost:3000"
                focus={!busy && serverField === 0}
              />,
              'OpenWebUI instance',
            )}
            {renderField(
              'Profile Name',
              serverField === 1,
              <TextInput
                value={profileInput}
                onChange={setProfileInput}
                onSubmit={() => void handleServerSubmit()}
                placeholder="default"
                focus={!busy && serverField === 1}
              />,
              'saved locally',
            )}
          </Box>
        )}

        {step === 'method' && (
          <Box flexDirection="column" gap={1} width={innerWidth}>
            <Text dimColor>
              Choose how to sign in to <Text color="cyan">{normalizedUrl}</Text>
            </Text>
            <Box flexDirection="column" width={innerWidth}>
              {methodOptions.map((opt, i) => {
                const active = i === safeMethodIdx;
                return (
                  <Box
                    key={`${opt.id}:${opt.provider ?? i}`}
                    flexDirection="column"
                    width={innerWidth}
                  >
                    <Box justifyContent="space-between" width={innerWidth}>
                      <Text color={active ? 'cyan' : 'white'} bold={active}>
                        {active ? '● ' : '○ '}
                        {opt.label}
                      </Text>
                      <Text color={active ? 'cyan' : 'gray'}>[{opt.badge}]</Text>
                    </Box>
                    {active && (
                      <Text dimColor>  {opt.description}</Text>
                    )}
                  </Box>
                );
              })}
            </Box>
          </Box>
        )}

        {step === 'credentials' && selectedMethod && (
          <Box flexDirection="column" gap={1} width={innerWidth}>
            <Box justifyContent="space-between" width={innerWidth}>
              <Text bold color="cyan">
                {selectedMethod.label}
              </Text>
              <Text dimColor>{normalizedUrl}</Text>
            </Box>

            {selectedMethod.id === 'api_key' &&
              renderField(
                'API Key or Session Token',
                true,
                <TextInput
                  value={tokenInput}
                  onChange={setTokenInput}
                  onSubmit={() => void handleCredentialsSubmit()}
                  placeholder="sk-..."
                  mask="*"
                  focus={!busy}
                />,
                'Settings > Account',
              )}

            {selectedMethod.id === 'oidc' && (
              <Box flexDirection="column" gap={1} width={innerWidth}>
                <Box justifyContent="space-between" width={innerWidth}>
                  <Text>
                    Mode:{' '}
                    <Text color="yellow" bold>
                      {nativeBrowser ? 'Browser sign-in' : oidcMode === 'browser'
                        ? 'Browser Session / API Key'
                        : 'OIDC Token Exchange'}
                    </Text>
                  </Text>
                  <Text dimColor>Tab: mode  Ctrl+O: browser</Text>
                </Box>
                {nativeBrowser ? (
                  !error && <Text wrap="wrap">{browserUrl || 'Waiting for OpenWebUI...'}</Text>
                ) : renderField(
                  oidcMode === 'browser' ? 'Session Token or API Key' : 'OIDC Access Token',
                  true,
                  <TextInput
                    value={tokenInput}
                    onChange={setTokenInput}
                    onSubmit={() => void handleCredentialsSubmit()}
                    placeholder="Paste token from browser or API key..."
                    mask="*"
                    focus={!busy}
                  />,
                )}
              </Box>
            )}

            {selectedMethod.id === 'password' && (
              <Box flexDirection="column" gap={1} width={innerWidth}>
                {renderField(
                  'Email',
                  credField === 0,
                  <TextInput
                    value={emailInput}
                    onChange={setEmailInput}
                    onSubmit={() => setCredField(1)}
                    placeholder="you@example.com"
                    focus={!busy && credField === 0}
                  />,
                )}
                {renderField(
                  'Password',
                  credField === 1,
                  <TextInput
                    value={passwordInput}
                    onChange={setPasswordInput}
                    onSubmit={() => void handleCredentialsSubmit()}
                    placeholder="Password"
                    mask="*"
                    focus={!busy && credField === 1}
                  />,
                )}
              </Box>
            )}

            {selectedMethod.id === 'ldap' && (
              <Box flexDirection="column" gap={1} width={innerWidth}>
                {renderField(
                  'LDAP Username',
                  credField === 0,
                  <TextInput
                    value={usernameInput}
                    onChange={setUsernameInput}
                    onSubmit={() => setCredField(1)}
                    placeholder="jdoe"
                    focus={!busy && credField === 0}
                  />,
                )}
                {renderField(
                  'Password',
                  credField === 1,
                  <TextInput
                    value={passwordInput}
                    onChange={setPasswordInput}
                    onSubmit={() => void handleCredentialsSubmit()}
                    placeholder="Password"
                    mask="*"
                    focus={!busy && credField === 1}
                  />,
                )}
              </Box>
            )}

            {selectedMethod.id === 'signup' && (
              <Box flexDirection="column" gap={1} width={innerWidth}>
                {renderField(
                  'Display Name',
                  credField === 0,
                  <TextInput
                    value={nameInput}
                    onChange={setNameInput}
                    onSubmit={() => setCredField(1)}
                    placeholder="Your Name"
                    focus={!busy && credField === 0}
                  />,
                )}
                {renderField(
                  'Email',
                  credField === 1,
                  <TextInput
                    value={emailInput}
                    onChange={setEmailInput}
                    onSubmit={() => setCredField(2)}
                    placeholder="you@example.com"
                    focus={!busy && credField === 1}
                  />,
                )}
                {renderField(
                  'Password',
                  credField === 2,
                  <TextInput
                    value={passwordInput}
                    onChange={setPasswordInput}
                    onSubmit={() => void handleCredentialsSubmit()}
                    placeholder="Password"
                    mask="*"
                    focus={!busy && credField === 2}
                  />,
                )}
              </Box>
            )}

            {selectedMethod.id === 'trusted_header' && (
              <Box flexDirection="column" gap={1} width={innerWidth}>
                {renderField(
                  'Header Name',
                  credField === 0,
                  <TextInput
                    value={headerNameInput}
                    onChange={setHeaderNameInput}
                    onSubmit={() => setCredField(1)}
                    placeholder="X-User-Email"
                    focus={!busy && credField === 0}
                  />,
                )}
                {renderField(
                  'Header Value',
                  credField === 1,
                  <TextInput
                    value={headerValueInput}
                    onChange={setHeaderValueInput}
                    onSubmit={() => void handleCredentialsSubmit()}
                    placeholder="you@example.com"
                    focus={!busy && credField === 1}
                  />,
                )}
              </Box>
            )}
          </Box>
        )}

        {step === 'mfa' && (
          <Box flexDirection="column" gap={1} width={innerWidth}>
            {renderField(
              'Two-Factor Authentication Code',
              true,
              <TextInput
                value={mfaCodeInput}
                onChange={setMfaCodeInput}
                onSubmit={() => void handleMfaSubmit()}
                placeholder="123456"
                focus={!busy}
              />,
              '6-digit or recovery code',
            )}
          </Box>
        )}

        {busy && (
          <Box marginTop={1} width={innerWidth}>
            <Text color="yellow">Authenticating...</Text>
          </Box>
        )}
        {info && !error && (
          <Box marginTop={1} width={innerWidth}>
            <Text color="green" wrap="wrap">
              {info}
            </Text>
          </Box>
        )}
        {error && (
          <Box marginTop={1} width={innerWidth}>
            <Text color="red" wrap="wrap">
              Error: {error}
            </Text>
          </Box>
        )}
        {ctrlCPending && (
          <Box marginTop={1} width={innerWidth}>
            <Text color="yellow">Press Ctrl+C again to exit</Text>
          </Box>
        )}

        <Box marginTop={1} flexDirection="column" width={innerWidth}>
          <Text dimColor>{divider}</Text>
          <Box justifyContent="space-between" width={innerWidth}>
            <Text dimColor>
              {nativeBrowser ? !error && 'Waiting for browser approval' : step === 'server'
                ? 'Tab: next field  Enter: connect'
                : step === 'method'
                  ? '↑/↓: select  Enter: continue'
                  : 'Tab: next field  Enter: sign in'}
            </Text>
            <Text dimColor>
              {step === 'server' ? (onCancel ? 'Esc: back' : 'Esc: quit') : 'Esc: back'}
            </Text>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
