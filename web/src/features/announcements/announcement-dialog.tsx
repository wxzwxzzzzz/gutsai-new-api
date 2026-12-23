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
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { RichContent } from '@/components/rich-content'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { getAnnouncementColorClass } from '@/lib/colors'
import { formatTimestampRelative } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { formatDateTimeObject } from '@/lib/time'
import { cn } from '@/lib/utils'

import type { PendingAnnouncement } from './api'

type AnnouncementDialogProps = {
  items: PendingAnnouncement[]
  saving: boolean
  error: Error | null
  onDismiss: () => void
  onConfirm: () => void
  onHistory?: () => void
}

export function AnnouncementDialog(props: AnnouncementDialogProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const confirmLabel = props.error ? t('Retry') : t('Got it')
  const failure = t('Failed to acknowledge announcements. Please try again.')
  const detail = props.error && getServerErrorMessage(props.error, failure)
  const typeLabels: Record<string, string> = {
    ongoing: t('Ongoing'),
    success: t('Success'),
    warning: t('Warning'),
    error: t('Error'),
  }

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !props.saving) props.onDismiss()
      }}
      showCloseButton={!props.saving}
      title={t('New announcements')}
      description={t('Latest platform updates and notices')}
      contentClassName='max-h-[min(88svh,var(--dialog-available-height,calc(100dvh-2rem)))] overflow-hidden rounded-[1.25rem] p-5 shadow-xl sm:max-w-lg'
      headerClassName='pe-7'
      titleClassName='text-[1.0625rem] font-semibold'
      descriptionClassName='text-[0.8125rem]'
      bodyClassName='py-3'
      footerClassName='-mx-5 -mb-5 flex-row flex-wrap items-center justify-end bg-transparent px-5 sm:px-6 sm:py-4'
      footer={
        <>
          {props.error && (
            <Alert variant='destructive' className='max-h-20 overflow-y-auto'>
              <AlertTitle>{failure}</AlertTitle>
              {detail && detail !== failure && (
                <AlertDescription>{detail}</AlertDescription>
              )}
            </Alert>
          )}
          {props.onHistory && (
            <Button
              type='button'
              variant='outline'
              className='rounded-full'
              onClick={props.onHistory}
              disabled={props.saving}
            >
              {t('Announcement history')}
            </Button>
          )}
          <Button
            type='button'
            size='lg'
            className='rounded-full px-4'
            onClick={props.onConfirm}
            disabled={props.saving}
            aria-busy={props.saving}
            autoFocus
          >
            {props.saving ? t('Saving...') : confirmLabel}
          </Button>
        </>
      }
    >
      <ul className='divide-y' tabIndex={0} aria-label={t('New announcements')}>
        {props.items.map((item) => {
          const date = new Date(item.publishDate)
          return (
            <li
              key={item.version}
              className='flex gap-3 py-4 first:pt-0 last:pb-0'
            >
              <span
                aria-hidden='true'
                className={cn(
                  'mt-2 size-2 shrink-0 rounded-full',
                  getAnnouncementColorClass(item.type || 'ongoing')
                )}
              />
              <div className='flex min-w-0 flex-1 flex-col gap-2'>
                {item.type && typeLabels[item.type] && (
                  <span className='sr-only'>{typeLabels[item.type]}</span>
                )}
                <RichContent
                  breaks
                  content={item.content}
                  className='font-medium'
                />
                {item.extra && (
                  <RichContent
                    breaks
                    content={item.extra}
                    className='text-muted-foreground text-xs'
                  />
                )}
                <time
                  dateTime={item.publishDate}
                  className='text-muted-foreground text-xs'
                >
                  {formatTimestampRelative(
                    date.getTime(),
                    'milliseconds',
                    locale
                  )}
                  {' · '}
                  {formatDateTimeObject(date)}
                </time>
              </div>
            </li>
          )
        })}
      </ul>
    </Dialog>
  )
}
