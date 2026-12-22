/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { Code2, Eye, Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { JsonCodeEditor } from '@/components/json-code-editor'
import { Button } from '@/components/ui/button'
import {
  FormControl,
  FormDescription,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import {
  bonusRuleError,
  MAX_BONUS_RULES,
  parseBonusDraft,
} from './lib/topup-bonus'

type TopupBonusEditorProps = {
  value: string
  onChange: (value: string) => void
  disabled: boolean
}

export function TopupBonusEditor(props: TopupBonusEditorProps) {
  const { t } = useTranslation()
  const id = useId()
  const [json, setJson] = useState(false)
  const draft = parseBonusDraft(props.value)
  const showJson = json || !draft
  const modes = [
    { value: 'off', label: t('Off') },
    { value: 'fixed', label: t('Fixed bonus') },
    { value: 'percent', label: t('Percentage bonus') },
  ] as const

  function update(data: NonNullable<typeof draft>) {
    props.onChange(JSON.stringify(data, null, 2))
  }

  function changeNumber(
    index: number,
    field: 'amount' | 'value',
    value: number
  ) {
    if (!draft) return
    draft.rules[index][field] = Number.isFinite(value) ? value : null
    update(draft)
  }

  let valueLabel = t('Value')
  if (draft?.mode === 'fixed') valueLabel = t('Bonus (CNY)')
  if (draft?.mode === 'percent') valueLabel = t('Bonus rate (%)')

  return (
    <FormItem className='min-w-0 gap-3 border-t pt-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <FormLabel>{t('Top-up bonus')}</FormLabel>
        <div className='flex flex-wrap gap-2'>
          {draft && !draft.rules.length && (
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={props.disabled}
              onClick={() =>
                update({
                  mode: draft.mode,
                  rules: [
                    { amount: 100, value: 5 },
                    { amount: 200, value: 12 },
                  ],
                })
              }
            >
              {t('Fill example')}
            </Button>
          )}
          <Button
            type='button'
            size='sm'
            variant='outline'
            aria-label={`${t('Top-up bonus')} · ${showJson ? t('Visual Editor') : t('JSON Editor')}`}
            disabled={!draft}
            onClick={() => setJson(!showJson)}
          >
            {showJson ? (
              <Eye aria-hidden='true' />
            ) : (
              <Code2 aria-hidden='true' />
            )}
            {showJson ? t('Visual Editor') : t('JSON Editor')}
          </Button>
        </div>
      </div>
      <FormDescription>
        {t(
          'Only Epay wallet payments in CNY qualify. Discounts take priority over bonuses.'
        )}
      </FormDescription>
      {showJson ? (
        <FormControl>
          <JsonCodeEditor
            value={props.value}
            onChange={props.onChange}
            ariaLabel={t('Top-up bonus')}
            disabled={props.disabled}
            name='TopupBonus'
          />
        </FormControl>
      ) : (
        <>
          <Select
            items={modes}
            value={draft.mode}
            disabled={props.disabled}
            onValueChange={(mode) => {
              if (mode) update({ ...draft, mode })
            }}
          >
            <FormControl>
              <SelectTrigger className='w-full sm:max-w-xs'>
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              <SelectGroup>
                {modes.map((mode) => (
                  <SelectItem key={mode.value} value={mode.value}>
                    {mode.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {draft.mode === 'fixed' && (
            <p className='text-muted-foreground text-sm'>
              {t('The amount paid must match the tier exactly.')}
            </p>
          )}
          {draft.mode === 'percent' && (
            <p className='text-muted-foreground text-sm'>
              {t(
                'Only the rate at the highest amount reached applies. The bonus rounds down to the nearest cent.'
              )}
            </p>
          )}
          {draft.rules.length > 0 && (
            <div className='max-h-80 space-y-3 overflow-y-auto pr-1'>
              {draft.rules.map((rule, index) => {
                const rowId = `${id}-tier-${index + 1}`
                const invalid = !!bonusRuleError(draft, index)
                return (
                  <div
                    key={rowId}
                    className='grid grid-cols-[1fr_1fr_auto] items-end gap-2'
                  >
                    <div className='grid min-w-0 gap-1.5'>
                      <Label htmlFor={rowId} className='text-xs'>
                        {t('Payment threshold (CNY)')}
                      </Label>
                      <Input
                        id={rowId}
                        type='number'
                        inputMode='decimal'
                        step='0.01'
                        min='0.01'
                        max='1000000'
                        value={rule.amount ?? ''}
                        aria-invalid={invalid}
                        disabled={props.disabled}
                        onChange={(event) =>
                          changeNumber(
                            index,
                            'amount',
                            event.target.valueAsNumber
                          )
                        }
                      />
                    </div>
                    <div className='grid min-w-0 gap-1.5'>
                      <Label htmlFor={`${rowId}-value`} className='text-xs'>
                        {valueLabel}
                      </Label>
                      <Input
                        id={`${rowId}-value`}
                        type='number'
                        inputMode='decimal'
                        step='0.01'
                        min='0.01'
                        value={rule.value ?? ''}
                        aria-invalid={invalid}
                        disabled={props.disabled}
                        onChange={(event) =>
                          changeNumber(
                            index,
                            'value',
                            event.target.valueAsNumber
                          )
                        }
                      />
                    </div>
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      aria-label={t('Delete rule')}
                      disabled={props.disabled}
                      onClick={() =>
                        update({
                          ...draft,
                          rules: draft.rules.filter((item) => item !== rule),
                        })
                      }
                    >
                      <Trash2 aria-hidden='true' />
                    </Button>
                  </div>
                )
              })}
            </div>
          )}
          <Button
            type='button'
            size='sm'
            variant='outline'
            className='justify-self-start'
            disabled={props.disabled || draft.rules.length >= MAX_BONUS_RULES}
            onClick={() =>
              update({
                ...draft,
                rules: [...draft.rules, { amount: null, value: null }],
              })
            }
          >
            <Plus aria-hidden='true' />
            {t('Add rule')}
          </Button>
        </>
      )}
      <FormMessage role='alert' />
    </FormItem>
  )
}
