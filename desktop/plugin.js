/**
 * Provider Usage — status-bar chip with polza.ai / routerai.ru balances.
 * Click on the chip reveals the "Расход провайдеров" pane with exact daily
 * stats. Backend: ~/.hermes/plugins/provider-usage/dashboard/plugin_api.py
 */
import { host, haptic, Tip, useQuery, icons } from '@hermes/plugin-sdk'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'

const ID = 'provider-usage'
const PANE_ID = 'provider-usage:stats'

// --- Пороги покраснения (₽, для каждого провайдера) ----------------------
// От WARN_FROM вниз чип плавно краснеет, на RED_AT и ниже — полностью
// красный с ⚠. Правьте здесь, затем ⌘K → "Reload desktop plugins".
const WARN_FROM = 70
const RED_AT = 30

const fmt = v => '\u20BD' + Number(v).toFixed(2)
const LABELS = { polza: 'polza', routerai: 'r-ai' }

// 0 → нейтральный, 1 → полностью красный, линейно между порогами.
const warnFrac = b => (b <= RED_AT ? 1 : b >= WARN_FROM ? 0 : (WARN_FROM - b) / (WARN_FROM - RED_AT))

const hm = iso => {
  const d = new Date(iso)
  return isNaN(d) ? String(iso) : d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}
const rel = iso => {
  const t = new Date(iso).getTime()
  if (isNaN(t)) return ''
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 60) return 'только что'
  const m = Math.floor(s / 60)
  if (m < 60) return m + ' мин назад'
  return Math.floor(m / 60) + ' ч ' + (m % 60) + ' мин назад'
}

const kfmt = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n || 0))

function StatsRow({ icon, children }) {
  return jsxs('div', {
    className: 'flex items-center gap-1.5',
    children: [
      jsx(icon, { size: 12, className: 'shrink-0 opacity-50' }),
      jsx('span', { children }),
    ],
  })
}

function StatsBlock({ stats, name }) {
  const s = stats?.[name]
  if (!s) return null
  if (s.error) {
    return jsx('div', { className: 'opacity-60', children: (LABELS[name] || name) + ': ' + s.error })
  }
  return jsxs('div', {
    className: 'flex flex-col gap-1',
    children: [
      jsxs('div', {
        className: 'flex items-center gap-1.5 font-medium',
        children: [
          jsx('span', { className: 'inline-block h-1.5 w-1.5 rounded-full bg-(--accent)', children: null }),
          LABELS[name] || name,
        ],
      }),
      jsx(StatsRow, {
        icon: icons.CreditCard,
        children: jsx('span', {
          children: jsx('span', {
            children: 'расход ' + fmt(s.spent) + (s.count ? '\u00A0· ' + s.count + ' запр.' : ''),
          }),
        }),
      }),
      jsx(StatsRow, {
        icon: icons.Zap,
        children: 'токены ' + kfmt(s.tokens_in) + ' вход / ' + kfmt(s.tokens_out) + ' выход',
      }),
      s.cached ? jsx(StatsRow, { icon: icons.Cloud, children: 'кеш ' + kfmt(s.cached) + ' токенов' }) : null,
      s.topups > 0 ? jsx(StatsRow, { icon: icons.Plus, children: 'пополнений на ' + fmt(s.topups) }) : null,
      s.day_open != null ? jsx(StatsRow, { icon: icons.Clock, children: 'на начало дня: ' + fmt(s.day_open) }) : null,
      (s.top_models || []).length
        ? jsxs(Fragment, {
            children: [
              jsx(StatsRow, { icon: icons.BarChart3, children: 'топ моделей:' }),
              jsxs('div', {
                className: 'ml-4 flex flex-col gap-0.5',
                children: s.top_models.map(t =>
                  jsx('div', { className: 'flex justify-between gap-3', children: [
                    jsx('span', { className: 'truncate', children: t.model }),
                    jsx('span', { className: 'shrink-0 tabular-nums opacity-80', children: fmt(t.cost) + (t.count > 1 ? ' ×' + t.count : '') }),
                  ]})
                ),
              }),
            ],
          })
        : null,
    ],
  })
}

function StatsPane({ rest }) {
  const q = useQuery({
    queryKey: [ID, 'stats'],
    queryFn: () => rest('/stats', { timeoutMs: 30000 }),
    refetchInterval: 120_000,
    retry: 1,
  })
  const stats = q.data?.stats
  const hasData = stats && Object.keys(stats).length > 0

  return jsxs('div', {
    className: 'flex h-full flex-col gap-2 p-3 text-[0.6875rem] leading-relaxed',
    children: [
      jsxs('div', { className: 'flex items-center justify-between', children: [
        jsx('div', { className: 'font-medium', children: 'Расход за сегодня' }),
        jsx('button', {
          type: 'button',
          className: 'opacity-60 hover:opacity-100',
          onClick: () => q.refetch(),
          children: q.isFetching ? '…' : '⟳ обновить',
        }),
      ]}),
      !hasData
        ? jsx('div', { className: 'opacity-60', children: q.isFetching ? 'Загружаю…' : (q.isError ? 'Ошибка: ' + (q.error?.message || 'unknown') : 'Нет данных') })
        : jsx('div', { className: 'flex flex-col gap-3', children: Object.keys(stats).map(n => jsx(StatsBlock, { stats, name: n })) }),
      hasData ? jsx('div', { className: 'mt-auto opacity-50', children: 'обновлено в ' + hm(q.data.checked_at) + ' · ' + rel(q.data.checked_at) }) : null,
    ],
  })
}

function BalancesChip({ rest }) {
  const q = useQuery({
    queryKey: [ID, 'balances'],
    queryFn: () => rest('/balances', { timeoutMs: 15000 }),
    refetchInterval: 60_000,
    retry: 1,
  })

  if (q.isError) {
    return jsx(Tip, {
      label: 'Провайдеры: бэкенд недоступен (' + (q.error?.message || 'ошибка') + ')',
      children: jsx('button', {
        type: 'button',
        className: 'px-1.5 text-[0.6875rem] text-(--ui-text-quaternary)',
        onClick: () => q.refetch(),
        children: '\u20BD --',
      }),
    })
  }

  const data = q.data
  if (!data) {
    return jsx('span', { className: 'px-1.5 text-[0.6875rem] text-(--ui-text-quaternary)', children: '\u20BD \u2026' })
  }

  const entries = Object.entries(data.providers || {})

  const tip = jsxs('div', {
    className: 'min-w-[190px]',
    children: [
      entries.map(([name, p]) =>
        jsxs('div', {
          className: 'flex items-baseline gap-2 whitespace-pre',
          children: [
            jsx('span', { className: 'opacity-60', children: (LABELS[name] || name) + ' ' }),
            jsx('span', { children: 'balance' in p ? fmt(p.balance) : '\u2014' }),
            p.spent_today > 0
              ? jsx('span', { className: 'opacity-60', children: ' \u2212' + fmt(p.spent_today) + ' сегодня' })
              : null,
            p.error ? jsx('span', { className: 'opacity-60', children: 'ошибка: ' + p.error }) : null,
          ],
        })
      ),
      jsx('div', {
        className: 'mt-1 whitespace-pre opacity-50',
        children: 'обновлено в ' + hm(data.checked_at) + ' \u00B7 ' + rel(data.checked_at) + ' · клик — статистика дня',
      }),
    ],
  })

  return jsx(Tip, {
    label: tip,
    children: jsx('button', {
      type: 'button',
      className:
        'inline-flex h-full items-center px-1.5 text-[0.6875rem] transition-colors ' +
        'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground',
      onClick: () => {
        haptic('tap')
        q.refetch()
        // штатный механизм панелей: reveal contribution pane <pluginId>:<paneId>
        if (typeof host.revealPane === 'function') host.revealPane(PANE_ID)
        else host.notify({ kind: 'info', message: 'Статистика: обновите Hermes Desktop (панели недоступны)' })
      },
      children: entries.map(([name, p], i) => {
        const frac = 'balance' in p ? warnFrac(p.balance) : 0
        const pct = Math.round(frac * 100)
        return jsxs('span', {
          className:
            'whitespace-nowrap transition-colors duration-700 ease-out ' +
            (pct > 0 ? '' : 'text-(--ui-text-tertiary)'),
          style:
            pct > 0
              ? { color: `color-mix(in srgb, var(--ui-text-tertiary), red ${pct}%)` }
              : undefined,
          children: [
            i > 0 ? jsx('span', { className: 'opacity-40 px-1', children: '\u00B7' }) : null,
            jsx('span', { className: 'opacity-60', children: (LABELS[name] || name) + ' ' }),
            'balance' in p ? (frac >= 1 ? '\u26A0 ' : '') + fmt(p.balance) : '\u20BD ?',
          ],
        })
      }),
    }),
  })
}

export default {
  id: ID,
  name: 'Provider Usage',
  register(ctx) {
    const rest = (path, opts) => ctx.rest(path, opts)
    ctx.register({
      id: 'chip',
      area: 'statusBar.right',
      order: 125,
      render: () => jsx(BalancesChip, { rest }),
    })
    ctx.register({
      id: 'stats',
      area: 'panes',
      title: 'Расход провайдеров',
      data: { placement: 'right', width: '300px' },
      render: () => jsx(StatsPane, { rest }),
    })
  },
}
