/**
 * Provider Usage — status-bar chip with polza.ai / routerai.ru balances.
 * Backend: ~/.hermes/plugins/provider-usage/dashboard/plugin_api.py
 */
import { haptic, Tip, useQuery } from '@hermes/plugin-sdk'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'
import { useState } from 'react'

const ID = 'provider-usage'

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

function StatsBlock({ stats, name }) {
  const s = stats?.[name]
  if (!s) return null
  if (s.error) {
    return jsx('div', { className: 'opacity-60', children: (LABELS[name] || name) + ': ' + s.error })
  }
  const rows = [
    `${LABELS[name]}: расход ${fmt(s.spent)}` + (s.count ? ` · ${s.count} запр.` : ''),
    `токены ${kfmt(s.tokens_in)} вход / ${kfmt(s.tokens_out)} выход` +
      (s.cached ? ` · ☁ ${kfmt(s.cached)} кеш` : ''),
  ]
  if (s.topups > 0) rows.push(`пополнений на ${fmt(s.topups)}`)
  if (s.day_open != null) rows.push(`на начало дня: ${fmt(s.day_open)}`)
  return jsxs('div', {
    className: 'flex flex-col gap-0.5',
    children: [
      rows.map(r => jsx('div', { children: r })),
      (s.top_models || []).length
        ? jsxs(Fragment, {
            children: [
              jsx('div', { className: 'mt-1 opacity-50', children: 'топ моделей:' }),
              s.top_models.map(t =>
                jsx('div', { className: 'flex justify-between gap-3', children: [
                  jsx('span', { className: 'truncate', children: t.model }),
                  jsx('span', { className: 'shrink-0 tabular-nums opacity-80', children: fmt(t.cost) + (t.count > 1 ? ' ×' + t.count : '') }),
                ]})
              ),
            ],
          })
        : null,
    ],
  })
}

function StatsPopup({ open, onClose, statsQ }) {
  if (!open) return null
  const stats = statsQ.data?.stats
  const hasData = stats && Object.keys(stats).length > 0
  return jsxs('div', {
    className:
      'fixed bottom-8 right-2 z-50 w-80 flex flex-col gap-2 p-3 text-[0.6875rem] leading-relaxed ' +
      'rounded-lg border border-(--border) bg-(--card) text-(--foreground) shadow-lg',
    onClick: e => e.stopPropagation(),
    children: [
      jsxs('div', { className: 'flex items-center justify-between', children: [
        jsx('span', { className: 'font-medium', children: 'Расход за сегодня' }),
        jsxs('span', { className: 'flex items-center gap-2', children: [
          jsx('button', {
            type: 'button',
            className: 'opacity-60 hover:opacity-100',
            onClick: () => statsQ.refetch(),
            children: statsQ.isFetching ? '…' : '⟳',
          }),
          jsx('button', { type: 'button', className: 'opacity-60 hover:opacity-100', onClick: onClose, children: '✕' }),
        ]}),
      ]}),
      !hasData
        ? jsx('div', { className: 'opacity-60', children: statsQ.isFetching ? 'Загружаю…' : 'Нет данных' })
        : jsx('div', { className: 'flex flex-col gap-2', children: Object.keys(stats).map(n => jsx(StatsBlock, { stats, name: n })) }),
      hasData ? jsx('div', { className: 'opacity-50', children: 'обновлено в ' + hm(statsQ.data.checked_at) + ' · ' + rel(statsQ.data.checked_at) }) : null,
    ],
  })
}

function BalancesChip({ rest }) {
  const [open, setOpen] = useState(false)
  const q = useQuery({
    queryKey: [ID, 'balances'],
    queryFn: () => rest('/balances', { timeoutMs: 15000 }),
    refetchInterval: 60_000,
    retry: 1,
  })
  const statsQ = useQuery({
    queryKey: [ID, 'stats'],
    queryFn: () => rest('/stats', { timeoutMs: 30000 }),
    enabled: open,
    refetchInterval: open ? 120_000 : false,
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

  return jsxs(Fragment, {
    children: [
      jsx(Tip, {
        label: tip,
        children: jsx('button', {
          type: 'button',
          className:
            'inline-flex h-full items-center px-1.5 text-[0.6875rem] transition-colors ' +
            (open
              ? 'text-foreground bg-(--chrome-action-hover)'
              : 'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover)'),
          onClick: () => {
            haptic('tap')
            setOpen(o => !o)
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
      }),
      jsx(StatsPopup, { open, onClose: () => setOpen(false), statsQ }),
    ],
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
  },
}
