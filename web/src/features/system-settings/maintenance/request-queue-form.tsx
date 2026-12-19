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
  queueConfig,
  queueFormValues,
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
  const defaults = useMemo(() => queueFormValues(props.config), [props.config])
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: defaults,
  })
  const { isDirty } = form.formState
  const saving = update.isPending
  const enabled = useWatch({ control: form.control, name: 'mode' }) !== 'off'
  // The option is atomic: never mix a refreshed config into a pending draft.
  useResetForm(form, isDirty || saving ? undefined : defaults)

  const save = form.handleSubmit((values) => {
    if (!isDirty || saving) return
    const config = queueConfig(values)
    update.mutate(
      { key: 'RequestQueueConfig', value: JSON.stringify(config) },
      {
        onSuccess: (result) => {
          if (!result.success) return
          form.reset(queueFormValues(config))
          props.onSaved(config)
        },
      }
    )
  })

  const lists = [
    ['groups', t('Dedicated groups')],
    ['channel_ids', t('Allowed Sub2API channel IDs')],
  ] as const
  const limits = [
    ['medium_mib', t('Medium threshold (MiB)'), 'large_mib'],
    ['large_mib', t('Large threshold (MiB)')],
    ['max_concurrent', t('Global concurrency'), 'per_user'],
    ['per_user', t('Per-user concurrency')],
    ['max_waiting', t('Max queued requests')],
    ['wait_seconds', t('Max wait (seconds)')],
  ] as const

  return (
    <Form {...form}>
      <SettingsForm noValidate onSubmit={save} className='items-start gap-y-4'>
        <SettingsPageFormActions
          onSave={save}
          onReset={() => form.reset(defaults)}
          isSaving={saving}
          isSaveDisabled={!isDirty}
          isResetDisabled={!isDirty}
        />
        <FormDirtyIndicator isDirty={isDirty} />
        <FormField
          control={form.control}
          name='mode'
          rules={{ deps: ['groups', 'channel_ids'] }}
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
                  'Only POST /v1/responses is eligible. Mixed groups bypass the queue.'
                )}{' '}
                {t(
                  'Compressed requests and requests of unknown size use the large queue.'
                )}
              </FormDescription>
            </FormItem>
          )}
        />
        {lists.map(([name, label]) => (
          <FormField
            key={name}
            control={form.control}
            name={name}
            render={({ field }) => (
              <FormItem>
                <FormLabel required={enabled}>{label}</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    disabled={saving}
                    required={enabled}
                    placeholder={t('Separate several values with commas')}
                    autoComplete='off'
                    spellCheck={false}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ))}
        <SettingsFormGrid className='grid-cols-2 items-start gap-4 lg:grid-flow-col lg:grid-cols-3 lg:grid-rows-[auto_auto]'>
          {limits.map(([name, label, deps]) => (
            <FormField
              key={name}
              name={name}
              control={form.control}
              rules={{ deps }}
              render={({ field }) => (
                <FormItem>
                  <FormLabel className='leading-snug'>{label}</FormLabel>
                  <FormControl describedBy={`${id}-limits`}>
                    <Input
                      {...field}
                      type='number'
                      min={schema.shape[name].minValue ?? undefined}
                      max={schema.shape[name].maxValue ?? undefined}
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
        <p id={`${id}-limits`} className='text-muted-foreground text-xs'>
          {t(
            'Medium and large queues have separate concurrency and waiting limits.'
          )}{' '}
          {t(
            'Limits apply per instance, not across the cluster. Queue timeouts may return HTTP 503.'
          )}
        </p>
        <FormField
          control={form.control}
          name='memory_guard'
          render={({ field }) => (
            <SettingsSwitchField
              controlId={`${id}-memory`}
              label={t('Reduce large request concurrency when memory is low')}
              description={t(
                'Memory protection uses this host and the New API container, not a separate upstream container.'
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
