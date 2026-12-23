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
import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { QQGroupPreview } from '@/components/layout/components/QQGroupEntry'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

import {
  SettingsControlGroup,
  SettingsForm,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { useResetForm } from '../hooks/use-reset-form'
import { useUpdateOption } from '../hooks/use-update-option'
import {
  parseQQGroupOption,
  qqGroupSchema,
  type QQGroupSettings,
} from './lib/qq-group'

export function QQGroupSettingsDialog(props: { option: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const update = useUpdateOption()
  const saved = useMemo(() => parseQQGroupOption(props.option), [props.option])
  const form = useForm<QQGroupSettings>({
    resolver: zodResolver(qqGroupSchema),
    defaultValues: saved,
  })
  useResetForm(form, saved)
  const name = useWatch({ control: form.control, name: 'name' })

  function onSubmit(values: QQGroupSettings) {
    if (update.isPending) return
    update.mutate(
      { key: 'GutsQQGroup', value: JSON.stringify(values) },
      {
        onSuccess: () => {
          form.reset(values)
          setOpen(false)
        },
      }
    )
  }

  return (
    <SettingsControlGroup className='flex flex-wrap items-center justify-between gap-2 space-y-0'>
      <div className='flex items-center gap-2'>
        <h4 className='text-sm font-medium'>{t('QQ group')}</h4>
        <Badge variant={saved.enabled ? 'secondary' : 'outline'}>
          {saved.enabled ? t('Enabled') : t('Disabled')}
        </Badge>
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (update.isPending) return
          if (next) form.reset()
          setOpen(next)
        }}
        trigger={
          <Button type='button' size='sm' variant='outline'>
            {t('QQ group settings')}
          </Button>
        }
        title={t('QQ group settings')}
        description={t(
          'Only signed-in users see this button. Add a group number, an invitation link, or both.'
        )}
        contentClassName='sm:max-w-lg'
        footer={
          <>
            <Button
              type='button'
              variant='outline'
              onClick={() => setOpen(false)}
              disabled={update.isPending}
            >
              {t('Cancel')}
            </Button>
            <Button
              type='submit'
              form='qq-group-settings'
              disabled={update.isPending || !form.formState.isDirty}
            >
              {update.isPending ? t('Saving...') : t('Save changes')}
            </Button>
          </>
        }
      >
        <Form {...form}>
          <SettingsForm
            id='qq-group-settings'
            className='flex flex-col gap-4'
            autoComplete='off'
            onSubmit={form.handleSubmit(onSubmit)}
          >
            <FormField
              control={form.control}
              name='enabled'
              rules={{ deps: 'number' }}
              render={({ field }) => (
                <SettingsSwitchItem className='py-0'>
                  <FormLabel>{t('Show in the console header')}</FormLabel>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={update.isPending}
                    />
                  </FormControl>
                </SettingsSwitchItem>
              )}
            />
            <FormField
              control={form.control}
              name='name'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Button label')}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      disabled={update.isPending}
                      placeholder={t('Optional, up to 20 characters')}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='number'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('QQ group number')}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      inputMode='numeric'
                      disabled={update.isPending}
                      placeholder={t('Users can copy this number')}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='link'
              rules={{ deps: 'number' }}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('QQ invitation link')}</FormLabel>
                  <FormControl>
                    <Textarea
                      {...field}
                      rows={1}
                      className='min-h-9'
                      inputMode='url'
                      spellCheck={false}
                      autoCapitalize='none'
                      disabled={update.isPending}
                      placeholder={t(
                        'Paste the HTTPS invitation link from qm.qq.com'
                      )}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='text-muted-foreground text-sm'>
                {t('Preview')}
              </span>
              <QQGroupPreview name={name} />
            </div>
          </SettingsForm>
        </Form>
      </Dialog>
    </SettingsControlGroup>
  )
}
