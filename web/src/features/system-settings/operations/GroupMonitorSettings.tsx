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
import { useQuery } from '@tanstack/react-query'
import { Reorder } from 'motion/react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AutoGroupOrderItem } from '@/components/auto-group-order-item'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import {
  FormControl,
  FormDescription,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { getGroups } from '@/features/users/api'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'

import {
  SettingsControlGroup,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import {
  MAX_MONITOR_GROUPS,
  monitorGroupName,
  type GroupMonitorConfig,
} from './lib/group-monitor'

type GroupMonitorSettingsProps = {
  value: GroupMonitorConfig | null
  onChange: (value: GroupMonitorConfig) => void
  collecting: boolean
  saving: boolean
}

export function GroupMonitorSettings(props: GroupMonitorSettingsProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const switchId = useId()
  const picker = useRef<HTMLInputElement>(null)
  const [confirmAll, setConfirmAll] = useState(false)
  const config = props.value
  const query = useQuery({
    queryKey: ['groups'],
    queryFn: async () => requireServerSuccess(await getGroups()),
    enabled: config?.enabled === true,
    meta: { errorToast: false },
  })

  if (!config) {
    return (
      <Alert>
        <AlertTitle>{t('Group monitor')}</AlertTitle>
        <AlertDescription>
          {t(
            'The saved monitor settings are invalid. Reset them to configure monitoring again.'
          )}
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={props.saving}
            onClick={() => props.onChange({ enabled: false, groups: [] })}
          >
            {t('Reset and disable monitoring')}
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  const groups = config.groups
  const atLimit = groups.length >= MAX_MONITOR_GROUPS
  const options = [...new Set(query.data?.data ?? [])]
    .filter(
      (name) =>
        monitorGroupName.safeParse(name).success && !groups.includes(name)
    )
    .sort((a, b) => a.localeCompare(b, locale))
    .map((name) => ({ label: name, value: name }))

  const reorder = (list: string[]) => {
    if (!props.saving) props.onChange({ ...config, groups: list })
  }

  const move = (index: number, direction: 'up' | 'down') => {
    const next = index + (direction === 'up' ? -1 : 1)
    if (next < 0 || next >= groups.length) return
    const list = [...groups]
    list.splice(next, 0, ...list.splice(index, 1))
    reorder(list)
  }

  const remove = (name: string) => {
    if (groups.length === 1) {
      setConfirmAll(true)
      return
    }
    reorder(groups.filter((group) => group !== name))
    picker.current?.focus()
  }

  return (
    <SettingsControlGroup>
      <SettingsSwitchField
        controlId={switchId}
        checked={config.enabled}
        disabled={props.saving}
        onCheckedChange={(enabled) => props.onChange({ ...config, enabled })}
        label={t('Group monitor')}
        description={t(
          'Show signed-in users the last 60 complete minutes of traffic for their available groups and models.'
        )}
      />
      {config.enabled && (
        <FormItem className='min-w-0 pb-2'>
          {!props.collecting && (
            <Alert>
              <AlertTitle>
                {t('Enable model performance metrics to collect monitor data.')}
              </AlertTitle>
            </Alert>
          )}
          <FormLabel>{t('Visible groups and order')}</FormLabel>
          <FormDescription>
            {t(
              'An empty list shows all available groups. Otherwise, only listed groups appear, in this order.'
            )}
          </FormDescription>
          {query.isLoading && (
            <LoadingState inline size='sm' message={t('Loading...')} />
          )}
          {query.isError && (
            <ErrorState
              className='min-h-24'
              title={t('Could not load groups')}
              onRetry={() => void query.refetch()}
            />
          )}
          <FormControl>
            <Combobox
              ref={picker}
              options={options}
              value={null}
              disabled={props.saving || !query.isSuccess || atLimit}
              className='w-full'
              placeholder={t('Add group')}
              onValueChange={(value: string | null) => {
                if (value && !groups.includes(value) && !atLimit) {
                  reorder([...groups, value])
                }
              }}
            />
          </FormControl>
          <FormMessage />
          {atLimit && (
            <p className='text-muted-foreground text-xs'>
              {t('You can list up to 256 groups.')}
            </p>
          )}
          {groups.length === 0 ? (
            <p role='status' className='text-muted-foreground text-sm'>
              {t('All available groups')}
            </p>
          ) : (
            <Reorder.Group
              as='ol'
              axis='y'
              values={groups}
              onReorder={reorder}
              aria-label={t('Visible groups and order')}
              className='flex min-w-0 flex-col gap-2'
              inert={props.saving}
            >
              {groups.map((name, index) => (
                <AutoGroupOrderItem
                  key={name}
                  group={name}
                  index={index}
                  count={groups.length}
                  leading={
                    <span className='text-muted-foreground text-xs tabular-nums'>
                      {formatNumber(index + 1, locale)}
                    </span>
                  }
                  onMove={move}
                  onRemove={remove}
                />
              ))}
            </Reorder.Group>
          )}
          <ConfirmDialog
            open={confirmAll}
            onOpenChange={setConfirmAll}
            title={t('Show all available groups?')}
            desc={t(
              'Removing the last group will show all available groups after saving.'
            )}
            confirmText={t('Remove')}
            disabled={props.saving}
            finalFocus={picker}
            handleConfirm={() => {
              reorder([])
              setConfirmAll(false)
            }}
          />
        </FormItem>
      )}
    </SettingsControlGroup>
  )
}
