/**
 * Provider Usage — status-bar chip with polza.ai / routerai.ru balances.
 * Backend: ~/.hermes/plugins/provider-usage/dashboard/plugin_api.py
 */
import { host, haptic, Tip, useQuery } from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'provider-usage'

const fmt = v => '\u20BD' + Number(v).toFixed(2)
const LABELS = { polza: 'polza', routerai: 'r-ai' }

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
        children: 'обновлено в ' + hm(data.checked_at) + ' \u00B7 ' + rel(data.checked_at),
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
      },
      children: entries.map(([name, p], i) =>
        jsxs('span', {
          className: 'whitespace-nowrap',
          children: [
            i > 0 ? jsx('span', { className: 'opacity-40 px-1', children: '\u00B7' }) : null,
            jsx('span', { className: 'opacity-60', children: (LABELS[name] || name) + ' ' }),
            'balance' in p ? fmt(p.balance) : '\u20BD ?',
          ],
        })
      ),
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
  },
}
