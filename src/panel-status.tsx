// Compact Orca-native status panel with the same worker contract as the full HTML panel.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Code,
  EmptyState,
  env,
  Heading,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  Row,
  set,
  shell,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import './protocol'
import type { MobileSnapshot } from './shared/types'
import { resolveUiLocale, uiText, type UiLocale } from './shared/ui-i18n'

const snapshot = atom<MobileSnapshot | null>(null)
const busy = atom(false)
const error = atom<string | null>(null)

async function refresh(): Promise<void> {
  try {
    set(error, null)
    set(snapshot, await plugin.request('mobile.state'))
  } catch (err) {
    set(error, err instanceof Error ? err.message : String(err))
  }
}

async function run(action: () => Promise<MobileSnapshot>): Promise<void> {
  if (read(busy)) return
  set(busy, true)
  set(error, null)
  try {
    set(snapshot, await action())
  } catch (err) {
    set(error, err instanceof Error ? err.message : String(err))
  } finally {
    set(busy, false)
  }
}

function toggleServer(): Promise<void> {
  const current = read(snapshot)
  return run(() => plugin.request('mobile.server.toggle', { enabled: !(current?.server.running ?? false) }))
}

function regenerate(): Promise<void> {
  return run(() => plugin.request('mobile.regenerate'))
}

function reconnectRelay(): Promise<void> {
  return run(() => plugin.request('mobile.relay.reconnect'))
}

async function openWeb(locale: UiLocale): Promise<void> {
  const current = read(snapshot)
  const url = current?.pairing.qrPayload || current?.pairing.preferredUrl
  if (!url) return
  try {
    const result = await shell.openExternal(url)
    if (!result.opened) {
      set(error, result.reason === 'cancelled' ? uiText(locale, 'actionFailed') : uiText(locale, 'actionFailed'))
    }
  } catch (err) {
    set(error, err instanceof Error ? err.message : String(err))
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('mobile.state.changed', (next) => set(snapshot, next)))
  void refresh()
}

function relative(ms: number | null | undefined, locale: UiLocale): string {
  if (!ms) return uiText(locale, 'never')
  const delta = Math.max(0, Date.now() - ms)
  const seconds = Math.floor(delta / 1000)
  if (seconds < 60) return uiText(locale, 'secondsAgo', { n: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return uiText(locale, 'minutesAgo', { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return uiText(locale, 'hoursAgo', { n: hours })
  return uiText(locale, 'daysAgo', { n: Math.floor(hours / 24) })
}

export default function Panel() {
  const locale = resolveUiLocale(env.locale)
  const txt = (key: Parameters<typeof uiText>[1], vars?: Record<string, string | number>): string =>
    uiText(locale, key, vars)
  const state = read(snapshot)
  const working = read(busy)
  const problem = read(error)

  if (!state) {
    return (
      <Stack gap="md">
        <Heading>AI-HUB Mobile</Heading>
        {problem ? (
          <Callout tone="danger" title={txt('loadErrorTitle')}>
            {problem}
          </Callout>
        ) : (
          <Row gap="sm" align="center">
            <Spinner label={txt('loading')} />
            <Text muted>{txt('loadingText')}</Text>
          </Row>
        )}
        <Button variant="outline" onPress={() => void refresh()}>
          {txt('retry')}
        </Button>
      </Stack>
    )
  }

  const { server, pairing, relay, tunnel, devices } = state
  const statusText = server.starting
    ? txt('starting')
    : server.running
      ? txt('running')
      : txt('stopped')
  const statusTone = server.starting
    ? 'accent'
    : server.running
      ? 'success'
      : server.error
        ? 'warning'
        : 'neutral'
  const online = devices.filter((d) => d.online).length

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="xs">
          <Heading>AI-HUB Mobile</Heading>
          <Text muted size="xs">
            v{state.version} · {state.hostName}
          </Text>
        </Stack>
        <Badge tone={statusTone}>{statusText}</Badge>
      </Row>

      {problem ? (
        <Callout tone="danger" title={txt('actionFailed')}>
          {problem}
        </Callout>
      ) : null}

      {!server.running && !server.starting ? (
        <Callout tone="warning" title={txt('stoppedTitle')}>
          {txt('stoppedBody')}
        </Callout>
      ) : null}

      <Card title={txt('connectionTitle')} description={txt('connectionDesc')}>
        <Stack gap="sm">
          <KeyValue
            items={[
              { label: txt('port'), value: server.port ? String(server.port) : '—' },
              { label: txt('lanUrl'), value: pairing.lanUrl || '—', code: true },
              {
                label: txt('publicUrl'),
                value: pairing.publicUrl || '—',
                ...(pairing.publicUrl ? { code: true } : {})
              },
              {
                label: txt('relay'),
                value: relay.configured
                  ? relay.connected
                    ? txt('relayConnected')
                    : txt('relayOffline')
                  : txt('relayOff'),
                tone: relay.connected ? 'success' : 'neutral'
              },
              {
                label: txt('tunnel'),
                value:
                  tunnel.provider === 'off'
                    ? txt('relayOff')
                    : tunnel.running
                      ? tunnel.url || txt('tunnelRunning')
                      : tunnel.error || txt('tunnelStopped')
              },
              {
                label: txt('pairedDevices'),
                value: `${devices.length} (${locale === 'zh' ? `${online} 在线` : `${online} online`})`
              },
              {
                label: txt('pairingPolicy'),
                value: pairing.policy === 'deny' ? txt('policyRefuse') : txt('policyAccept')
              }
            ]}
          />
        </Stack>
      </Card>

      <Row gap="xs" wrap>
        <Button
          icon={server.running ? 'stop' : 'play'}
          disabled={working}
          onPress={() => void toggleServer()}
        >
          {server.running ? txt('stopServer') : txt('startServer')}
        </Button>
        <Button variant="outline" icon="refresh" disabled={working} onPress={() => void regenerate()}>
          {txt('newPairingCode')}
        </Button>
        <Button
          variant="outline"
          icon="plug"
          disabled={working || !relay.configured}
          onPress={() => void reconnectRelay()}
        >
          {txt('reconnectRelay')}
        </Button>
        <Button
          variant="ghost"
          icon="globe"
          disabled={!pairing.qrPayload}
          onPress={() => void openWeb(locale)}
        >
          {txt('openMobileWeb')}
        </Button>
      </Row>

      {pairing.qrPayload ? (
        <Card title={txt('pairingLinkTitle')} description={txt('pairingLinkDesc')}>
          <Stack gap="sm">
            <Text muted size="xs">
              {txt('ticketPrefixHint', { prefix: pairing.ticketPrefix })}
            </Text>
            <Code block>{pairing.qrPayload}</Code>
          </Stack>
        </Card>
      ) : null}

      {devices.length === 0 ? (
        <EmptyState icon="agent" title={txt('noDevicesTitle')} description={txt('noDevicesDesc')} />
      ) : (
        <List label={txt('pairedDevicesLabel')}>
          {devices.map((device) => (
            <ListItem
              key={device.id}
              icon="agent"
              title={device.name}
              description={`${device.platform} · ${
                device.online ? txt('online') : txt('lastSeen', { time: relative(device.lastSeenAt, locale) })
              } · ${device.channel || 'lan'}`}
              current={device.online}
            />
          ))}
        </List>
      )}

      <Card title={txt('recentActivityTitle')} description={txt('recentActivityDesc')}>
        {state.activity.length === 0 ? (
          <Text muted size="xs">
            {txt('noActivity')}
          </Text>
        ) : (
          <Stack gap="xs">
            {state.activity
              .slice(-4)
              .reverse()
              .map((event, index) => (
                <Row key={`${event.at}-${index}`} justify="between" gap="sm">
                  <Text size="xs" truncate>
                    {event.title}
                  </Text>
                  <Text muted size="xs">
                    {relative(event.at, locale)}
                  </Text>
                </Row>
              ))}
          </Stack>
        )}
      </Card>

      <Row justify="between" align="center">
        <Text muted size="xs">
          {txt('inbox', { count: state.inbox.count })}
        </Text>
        <Button variant="ghost" size="sm" icon="refresh" disabled={working} onPress={() => void refresh()}>
          {txt('refresh')}
        </Button>
      </Row>
    </Stack>
  )
}
