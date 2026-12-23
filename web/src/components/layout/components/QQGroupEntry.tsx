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
import { ArrowDown01Icon, UserMultipleIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Button, buttonVariants } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  qqGroupSchema,
  type QQGroupSettings,
} from '@/features/system-settings/site/lib/qq-group'
import { cn } from '@/lib/utils'

const pillClass =
  'min-w-0 shrink rounded-full bg-linear-110 from-[#166fad] via-[#555ebd] to-[#b82e7a] text-white'
const actionClass =
  'h-8 rounded-full bg-transparent text-white hover:bg-black/10 focus-visible:ring-inset [a]:hover:bg-black/10'
const labelClass =
  'min-w-0 shrink gap-1 px-2 text-xs font-semibold max-[375px]:px-1 sm:gap-1.5 sm:px-3.5 sm:text-sm'

function QQGroupLabel(props: { name: string }) {
  const { t } = useTranslation()
  const mobileLabel = t('QQ group')
  return (
    <>
      <HugeiconsIcon
        icon={UserMultipleIcon}
        data-icon='inline-start'
        aria-hidden='true'
        className='max-[375px]:hidden'
      />
      <span className='max-w-16 truncate max-[375px]:hidden sm:hidden'>
        {mobileLabel}
      </span>
      <span className='min-[375px]:hidden'>
        {mobileLabel.length <= 3 ? mobileLabel : 'QQ'}
      </span>
      <span className='hidden max-w-[12em] truncate sm:inline'>
        {props.name || t('QQ community')}
      </span>
    </>
  )
}

export function QQGroupPreview(props: { name: string }) {
  return (
    <span className={cn(buttonVariants(), pillClass, labelClass)}>
      <QQGroupLabel name={props.name.trim()} />
    </span>
  )
}

type QQGroupEntryProps = {
  group: Omit<QQGroupSettings, 'enabled'> | null
}

export function QQGroupEntry(props: QQGroupEntryProps) {
  const { t } = useTranslation()
  if (!props.group) return null
  const result = qqGroupSchema.safeParse({ enabled: true, ...props.group })
  if (!result.success || !result.data.enabled) return null

  const group = result.data
  const name = group.name || t('QQ community')
  const numberLabel = group.link ? t('Show QQ group number') : name
  return (
    <ButtonGroup className={pillClass} aria-label={t('QQ group')}>
      {group.link && (
        <Button
          nativeButton={false}
          role='link'
          render={
            <a href={group.link} target='_blank' rel='noopener noreferrer' />
          }
          aria-label={name}
          aria-description={t('Open in new tab')}
          title={name}
          className={cn(
            actionClass,
            labelClass,
            group.number && 'pe-1.5 sm:pe-2'
          )}
        >
          <QQGroupLabel name={name} />
        </Button>
      )}
      {group.number && (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                size={group.link ? 'icon' : 'default'}
                aria-label={numberLabel}
                title={numberLabel}
                className={cn(
                  actionClass,
                  group.link ? 'w-7 border-s border-s-white/30' : labelClass
                )}
              />
            }
          >
            {group.link ? (
              <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden='true' />
            ) : (
              <QQGroupLabel name={name} />
            )}
          </PopoverTrigger>
          <PopoverContent
            sideOffset={8}
            className='max-w-[calc(100vw-2rem)] p-3'
          >
            <PopoverHeader>
              <PopoverTitle className='wrap-anywhere'>{name}</PopoverTitle>
              <PopoverDescription>
                {t('Search for this group number in QQ.')}
              </PopoverDescription>
            </PopoverHeader>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='font-semibold tabular-nums select-all'>
                {group.number}
              </span>
              <CopyButton
                size='sm'
                variant='outline'
                value={group.number}
                aria-label={t('Copy group number')}
              >
                {t('Copy group number')}
              </CopyButton>
            </div>
          </PopoverContent>
        </Popover>
      )}
    </ButtonGroup>
  )
}
