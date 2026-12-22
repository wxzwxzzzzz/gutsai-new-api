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
import { zodResolver } from '@hookform/resolvers/zod'
import { useId, useMemo } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

import { FormDirtyIndicator } from '../components/form-dirty-indicator'
import {
  SettingsForm,
  SettingsFormGrid,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { useResetForm } from '../hooks/use-reset-form'
import { useUpdateOption } from '../hooks/use-update-option'
import {
  createQueueFormSchema,
  maxPerUserConcurrency,
  queueModeLabels,
  type RequestQueueConfig,
} from './lib/request-queue'

type RequestQueueFormProps = {
  config: RequestQueueConfig
  onSaved: (config: RequestQueueConfig) => void
}

export function RequestQueueForm(props: RequestQueueFormProps) {
  const { t } = useTranslation()
  const id = useId()
  const update = useUpdateOption()
  const schema = useMemo(() => createQueueFormSchema(t), [t])
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: props.config,
  })
  const { isDirty } = form.formState
  const saving = update.isPending
  const globalLimit = useWatch({
    control: form.control,
    name: 'max_concurrent',
  })
  const perUserMax = Math.min(
    schema.shape.max_concurrent.safeParse(globalLimit).data ??
      maxPerUserConcurrency,
    maxPerUserConcurrency
  )
  // The option is atomic: never mix a refreshed config into a pending draft.
  useResetForm(form, isDirty || saving ? undefined : props.config)

  const save = form.handleSubmit((config) => {
    if (!isDirty || saving) return
    update.mutate(
      { key: 'RequestQueueConfig', value: JSON.stringify(config) },
      {
        onSuccess: (result) => {
          if (!result.success) return
          form.reset(config)
          props.onSaved(config)
        },
      }
    )
  })

  const limits = [
    ['max_concurrent', t('Global concurrency'), 'limits', 'per_user'],
    ['per_user', t('Default per-user concurrency'), 'limits'],
    ['max_waiting', t('Max waiting requests (total)'), 'waiting'],
    ['wait_seconds', t('Max wait (seconds)'), 'waiting'],
    ['medium_mib', t('Medium threshold (MiB)'), 'budget', 'large_mib'],
    ['large_mib', t('Large threshold (MiB)'), 'budget'],
  ] as const

  return (
    <Form {...form}>
      <SettingsForm noValidate onSubmit={save} className='items-start gap-y-4'>
        <SettingsPageFormActions
          onSave={save}
          onReset={() => form.reset(props.config)}
          isSaving={saving}
          isSaveDisabled={!isDirty}
          isResetDisabled={!isDirty}
        />
        <FormDirtyIndicator isDirty={isDirty} />
        <FormField
          control={form.control}
          name='mode'
          render={({ field }) => (
            <FormItem data-settings-form-span='full'>
              <div className='flex flex-wrap items-center gap-x-6 gap-y-3'>
                <FormLabel id={id}>{t('Mode')}</FormLabel>
                <FormControl>
                  <RadioGroup
                    aria-labelledby={id}
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={saving}
                    className='flex w-auto flex-wrap gap-x-6 gap-y-3'
                  >
                    {Object.entries(queueModeLabels(t)).map(([mode, label]) => (
                      <Label
                        key={mode}
                        htmlFor={`${id}-${mode}`}
                        className='cursor-pointer font-normal'
                      >
                        <RadioGroupItem id={`${id}-${mode}`} value={mode} />
                        {label}
                      </Label>
                    ))}
                  </RadioGroup>
                </FormControl>
              </div>
              <FormDescription className='text-xs'>
                {t(
                  'In Enforce mode, model calls and model task submissions from all accounts share one fair queue. Non-model requests never queue.'
                )}
              </FormDescription>
            </FormItem>
          )}
        />
        <SettingsFormGrid className='grid-cols-2 items-start gap-4 lg:grid-flow-col lg:grid-cols-3 lg:grid-rows-[auto_auto]'>
          {limits.map(([name, label, hint, deps]) => (
            <FormField
              key={name}
              name={name}
              control={form.control}
              rules={{ deps }}
              render={({ field }) => (
                <FormItem>
                  <FormLabel className='leading-snug'>{label}</FormLabel>
                  <FormControl describedBy={`${id}-${hint}`}>
                    <Input
                      {...field}
                      type='number'
                      min={schema.shape[name].minValue ?? undefined}
                      max={
                        name === 'per_user'
                          ? perUserMax
                          : (schema.shape[name].maxValue ?? undefined)
                      }
                      step={1}
                      disabled={saving}
                      onChange={({ target }) =>
                        field.onChange(target.value ? target.valueAsNumber : '')
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          ))}
        </SettingsFormGrid>
        <SettingsFormGrid className='text-muted-foreground gap-2 text-xs lg:grid-cols-3 lg:gap-4'>
          <p id={`${id}-limits`}>
            {t(
              'Global concurrency accepts {{min}}–{{max}}. Memory protection can lower the effective limit.',
              {
                min: schema.shape.max_concurrent.minValue,
                max: schema.shape.max_concurrent.maxValue,
              }
            )}{' '}
            {t(
              'Concurrency and waiting limits apply across all request sizes. Each user’s limit covers all their API keys and models.'
            )}
          </p>
          <p id={`${id}-waiting`}>
            {t(
              'Limits apply per instance, not across the cluster. Queue timeouts may return HTTP 503.'
            )}
          </p>
          <p id={`${id}-budget`}>
            {t(
              'Medium requests have a memory budget. Large requests and requests of unknown size share a separate budget.'
            )}
          </p>
        </SettingsFormGrid>
        <FormField
          control={form.control}
          name='memory_guard'
          render={({ field }) => (
            <SettingsSwitchField
              controlId={`${id}-memory`}
              label={t('Adapt concurrency to memory pressure')}
              description={t(
                'Checks the host and New API container separately. Reserves one slot for ordinary requests when capacity exceeds one. Ignores swap and upstream containers. Critical pressure pauses new requests. Limits recover gradually.'
              )}
              checked={field.value}
              onCheckedChange={field.onChange}
              disabled={saving}
              className='py-0'
            />
          )}
        />
      </SettingsForm>
    </Form>
  )
}
