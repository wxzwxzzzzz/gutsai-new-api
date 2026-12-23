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
import { useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { Plus, Trash2, Save } from 'lucide-react'
import { nanoid } from 'nanoid'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import * as z from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { StaticDataTable } from '@/components/data-table/static/static-data-table'
import { StaticRowActions } from '@/components/data-table/static/static-row-actions'
import { DateTimePicker } from '@/components/datetime-picker'
import { Dialog } from '@/components/dialog'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { refreshAnnouncements } from '@/features/announcements/api'
import { toIntlLocale } from '@/i18n/languages'
import { getAnnouncementColorClass } from '@/lib/colors'
import dayjs from '@/lib/dayjs'
import { formatTimestampRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import { SettingsSwitchField } from '../components/settings-form-layout'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'

type Announcement = {
  id: number | string
  notifyNonce?: string
  content: string
  publishDate: string
  type: 'default' | 'ongoing' | 'success' | 'warning' | 'error'
  extra?: string
}

type AnnouncementsSectionProps = {
  enabled: boolean
  data: string
}

function announcementSchema(t: TFunction) {
  return z.object({
    content: z
      .string()
      .max(500, t('Enter at most {{count}} characters', { count: 500 }))
      .refine((content) => !!content.trim(), t('This field is required')),
    publishDate: z.iso.datetime({
      offset: true,
      error: t('Select publish date'),
    }),
    type: z.enum(['default', 'ongoing', 'success', 'warning', 'error']),
    notifyAgain: z.boolean(),
    extra: z
      .string()
      .max(100, t('Enter at most {{count}} characters', { count: 100 }))
      .optional(),
  })
}

type AnnouncementFormValues = z.infer<ReturnType<typeof announcementSchema>>

const ANNOUNCEMENT_FORM_ID = 'announcement-form'

function parseAnnouncements(data: string): Announcement[] {
  try {
    const entries = JSON.parse(data || '[]')
    if (!Array.isArray(entries)) return []
    // The server uses one-based IDs for legacy entries without an ID.
    return entries.map((item, index) => ({ ...item, id: item.id || index + 1 }))
  } catch {
    return []
  }
}

export function AnnouncementsSection({
  enabled,
  data,
}: AnnouncementsSectionProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const updateOption = useUpdateOption()
  const [source, setSource] = useState({ data, enabled })
  const [announcements, setAnnouncements] = useState(() =>
    parseAnnouncements(data)
  )
  const [saved, setSaved] = useState(announcements)
  const [isEnabled, setIsEnabled] = useState(enabled)
  const [selectedIds, setSelectedIds] = useState<Announcement['id'][]>([])
  const [showDialog, setShowDialog] = useState(false)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [editingAnnouncement, setEditingAnnouncement] =
    useState<Announcement | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<'single' | 'batch'>('single')
  const savedById = useMemo(
    () => new Map(saved.map((item) => [item.id, item])),
    [saved]
  )
  const hasChanges = announcements !== saved
  const typeOptions = [
    { value: 'default', label: t('Default'), badgeVariant: 'neutral' },
    { value: 'ongoing', label: t('Ongoing'), badgeVariant: 'info' },
    { value: 'success', label: t('Success'), badgeVariant: 'success' },
    { value: 'warning', label: t('Warning'), badgeVariant: 'warning' },
    { value: 'error', label: t('Error'), badgeVariant: 'danger' },
  ] as const

  const schema = useMemo(() => announcementSchema(t), [t])
  const form = useForm<AnnouncementFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      content: '',
      publishDate: '',
      type: 'default',
      extra: '',
      notifyAgain: false,
    },
  })

  // A switch-only save must not clear edits still awaiting Save Settings.
  if (source.data !== data || source.enabled !== enabled) {
    setSource({ data, enabled })
    if (source.enabled !== enabled) setIsEnabled(enabled)
    if (source.data !== data) {
      const entries = parseAnnouncements(data)
      setSaved(entries)
      setAnnouncements(entries)
      setSelectedIds([])
    }
  }

  const handleToggleEnabled = (checked: boolean) => {
    updateOption.mutate(
      { key: 'console_setting.announcements_enabled', value: checked },
      {
        onSuccess: () => {
          setIsEnabled(checked)
          refreshAnnouncements(client, 'announcement')
        },
      }
    )
  }

  const handleAdd = () => {
    setEditingAnnouncement(null)
    form.reset({
      content: '',
      publishDate: new Date().toISOString(),
      type: 'default',
      extra: '',
      notifyAgain: false,
    })
    setShowDialog(true)
  }

  const handleEdit = (announcement: Announcement) => {
    setEditingAnnouncement(announcement)
    form.reset({
      content: announcement.content,
      publishDate: announcement.publishDate,
      type: announcement.type || 'default',
      extra: announcement.extra || '',
      notifyAgain:
        savedById.has(announcement.id) &&
        savedById.get(announcement.id)?.notifyNonce !==
          announcement.notifyNonce,
    })
    setShowDialog(true)
  }

  const handleDelete = (announcement: Announcement) => {
    setEditingAnnouncement(announcement)
    setDeleteTarget('single')
    setShowDeleteDialog(true)
  }

  const handleBatchDelete = () => {
    if (selectedIds.length === 0) {
      toast.error(t('Please select items to delete'))
      return
    }
    setDeleteTarget('batch')
    setShowDeleteDialog(true)
  }

  const confirmDelete = () => {
    if (deleteTarget === 'single' && editingAnnouncement) {
      setAnnouncements((prev) =>
        prev.filter((item) => item.id !== editingAnnouncement.id)
      )
      setSelectedIds((ids) => ids.filter((id) => id !== editingAnnouncement.id))
      toast.success(t('Announcement deleted. Click "Save Settings" to apply.'))
    } else if (deleteTarget === 'batch') {
      setAnnouncements((prev) =>
        prev.filter((item) => !selectedIds.includes(item.id))
      )
      setSelectedIds([])
      toast.success(
        t('{{count}} announcements deleted. Click "Save Settings" to apply.', {
          count: selectedIds.length,
        })
      )
    }
    setShowDeleteDialog(false)
    setEditingAnnouncement(null)
  }

  const handleSubmitForm = (values: AnnouncementFormValues) => {
    const { notifyAgain, ...fields } = values
    if (editingAnnouncement) {
      const updated = { ...editingAnnouncement, ...fields }
      const original = savedById.get(updated.id)
      if (original) {
        if (!notifyAgain) {
          updated.notifyNonce = original.notifyNonce
        } else if (updated.notifyNonce === original.notifyNonce) {
          updated.notifyNonce = nanoid()
        }
      }
      setAnnouncements((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      )
      toast.success(t('Announcement updated. Click "Save Settings" to apply.'))
    } else {
      // Keep numeric IDs compatible with the legacy editor, even when the
      // highest existing row was deleted in this same unsaved batch.
      const used = new Set(
        [...saved, ...announcements].map((item) => String(item.id))
      )
      let id = dayjs().valueOf()
      while (used.has(String(id))) id++
      const added = { id, ...fields, notifyNonce: nanoid() }
      setAnnouncements((prev) => [...prev, added])
      toast.success(t('Announcement added. Click "Save Settings" to apply.'))
    }
    setShowDialog(false)
  }

  const handleSaveAll = () => {
    updateOption.mutate(
      {
        key: 'console_setting.announcements',
        value: JSON.stringify(announcements),
      },
      {
        onSuccess: () => {
          setSaved(announcements)
          refreshAnnouncements(client, 'announcement')
        },
      }
    )
  }

  const toggleSelectAll = (checked: boolean) => {
    setSelectedIds(checked ? announcements.map((item) => item.id) : [])
  }

  const toggleSelectOne = (id: Announcement['id'], checked: boolean) => {
    setSelectedIds((prev) =>
      checked ? [...prev, id] : prev.filter((item) => item !== id)
    )
  }

  const sortedAnnouncements = useMemo(() => {
    return [...announcements].sort((a, b) => {
      return (
        new Date(b.publishDate).getTime() - new Date(a.publishDate).getTime()
      )
    })
  }, [announcements])

  return (
    <SettingsSection title={t('Announcements')}>
      <div className='space-y-4'>
        <SettingsSwitchField
          controlId='announcements-enabled'
          checked={isEnabled}
          onCheckedChange={handleToggleEnabled}
          disabled={updateOption.isPending}
          label={t('Enabled')}
          description={t(
            'Turning this off hides the list and pauses its reminders without confirming them. The system notice is separate.'
          )}
          className='py-0'
        />
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            onClick={handleAdd}
            size='sm'
            disabled={updateOption.isPending || announcements.length >= 100}
          >
            <Plus data-icon='inline-start' />
            {t('Add Announcement')}
          </Button>
          <Button
            onClick={handleBatchDelete}
            size='sm'
            variant='destructive'
            disabled={selectedIds.length === 0 || updateOption.isPending}
          >
            <Trash2 data-icon='inline-start' />
            {t('Delete (')}
            {selectedIds.length})
          </Button>
          <Button
            onClick={handleSaveAll}
            size='sm'
            variant='secondary'
            disabled={!hasChanges || updateOption.isPending}
          >
            <Save data-icon='inline-start' />
            {updateOption.isPending ? t('Saving...') : t('Save Settings')}
          </Button>
        </div>
        <p className='text-muted-foreground text-sm'>
          {t(
            'Click “Save Settings” to publish new announcements at the selected time or withdraw deleted ones.'
          )}
          {announcements.length >= 100 &&
            t('Announcements cannot exceed 100 entries')}
        </p>

        <StaticDataTable
          data={sortedAnnouncements}
          getRowKey={(announcement) => announcement.id}
          emptyContent={t(
            'No announcements yet. Click "Add Announcement" to create one.'
          )}
          columns={[
            {
              id: 'select',
              header: (
                <Checkbox
                  aria-label={t('Select all')}
                  checked={
                    selectedIds.length === announcements.length &&
                    announcements.length > 0
                  }
                  onCheckedChange={toggleSelectAll}
                />
              ),
              className: 'w-12',
              cell: (announcement) => (
                <Checkbox
                  aria-label={t('Select row')}
                  checked={selectedIds.includes(announcement.id)}
                  onCheckedChange={(checked) =>
                    toggleSelectOne(announcement.id, checked as boolean)
                  }
                />
              ),
            },
            {
              id: 'content',
              header: t('Content'),
              cellClassName: 'max-w-xs truncate',
              cell: (announcement) => (
                <>
                  {savedById.has(announcement.id) &&
                    savedById.get(announcement.id)?.notifyNonce !==
                      announcement.notifyNonce && (
                      <StatusBadge
                        variant='info'
                        label={t('Will notify again')}
                        copyable={false}
                        className='me-2'
                      />
                    )}
                  {announcement.content}
                </>
              ),
            },
            {
              id: 'publish-date',
              header: t('Publish Date'),
              cell: (announcement) => (
                <div className='flex flex-col gap-1'>
                  <span className='text-sm font-medium'>
                    {formatTimestampRelative(
                      new Date(announcement.publishDate).getTime(),
                      'milliseconds',
                      locale
                    )}
                  </span>
                  <span className='text-muted-foreground text-xs'>
                    {dayjs(announcement.publishDate).format(
                      'YYYY-MM-DD HH:mm:ss'
                    )}
                  </span>
                </div>
              ),
            },
            {
              id: 'type',
              header: t('Type'),
              cell: (announcement) => (
                <StatusBadge
                  label={
                    typeOptions.find((opt) => opt.value === announcement.type)
                      ?.label ?? t('Default')
                  }
                  variant={
                    typeOptions.find((opt) => opt.value === announcement.type)
                      ?.badgeVariant ?? 'neutral'
                  }
                  copyable={false}
                />
              ),
            },
            {
              id: 'extra',
              header: t('Extra'),
              cellClassName: 'text-muted-foreground max-w-xs truncate',
              cell: (announcement) => announcement.extra || '-',
            },
            {
              id: 'actions',
              header: t('Actions'),
              cell: (announcement) => (
                <StaticRowActions
                  editLabel={t('Edit')}
                  deleteLabel={t('Delete')}
                  menuLabel={t('Open menu')}
                  editDisabled={updateOption.isPending}
                  deleteDisabled={updateOption.isPending}
                  onEdit={() => handleEdit(announcement)}
                  onDelete={() => handleDelete(announcement)}
                />
              ),
            },
          ]}
        />
      </div>

      <Dialog
        open={showDialog}
        onOpenChange={setShowDialog}
        title={
          editingAnnouncement ? t('Edit Announcement') : t('Add Announcement')
        }
        description={t(
          'Create or update system announcements for the dashboard'
        )}
        contentClassName='max-w-2xl'
        contentHeight='auto'
        bodyClassName='space-y-4'
        footer={
          <>
            <Button
              type='button'
              variant='outline'
              onClick={() => setShowDialog(false)}
            >
              {t('Cancel')}
            </Button>
            <Button type='submit' form={ANNOUNCEMENT_FORM_ID}>
              {editingAnnouncement ? t('Update') : t('Add')}
            </Button>
          </>
        }
      >
        <Form {...form}>
          <form
            id={ANNOUNCEMENT_FORM_ID}
            onSubmit={form.handleSubmit(handleSubmitForm)}
            className='space-y-4'
          >
            <FormField
              control={form.control}
              name='content'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Content')}</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder={t(
                        'Enter announcement content (supports Markdown/HTML)'
                      )}
                      rows={4}
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    {t('Maximum 500 characters. Supports Markdown and HTML.')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            {editingAnnouncement && savedById.has(editingAnnouncement.id) && (
              <FormField
                control={form.control}
                name='notifyAgain'
                render={({ field }) => (
                  <SettingsSwitchField
                    controlId='announcement-notify-again'
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    label={t('Edit and notify again')}
                    description={t(
                      'Ordinary edits do not repeat the reminder. Turn this on and save the list to notify everyone again.'
                    )}
                  />
                )}
              />
            )}
            <FormField
              control={form.control}
              name='publishDate'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Publish Date')}</FormLabel>
                  <FormControl>
                    <DateTimePicker
                      value={field.value ? new Date(field.value) : undefined}
                      onChange={(date) =>
                        field.onChange(date ? date.toISOString() : '')
                      }
                      placeholder={t('Select publish date')}
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Date and time when this announcement should be displayed'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='type'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Type')}</FormLabel>
                  <Select
                    items={typeOptions.map((option) => ({
                      value: option.value,
                      label: (
                        <div className='flex items-center gap-2'>
                          <div
                            className={cn(
                              'size-3 rounded-full',
                              getAnnouncementColorClass(option.value)
                            )}
                          />
                          {option.label}
                        </div>
                      ),
                    }))}
                    onValueChange={field.onChange}
                    value={field.value}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue
                          placeholder={t('Select announcement type')}
                        />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent alignItemWithTrigger={false}>
                      <SelectGroup>
                        {typeOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            <div className='flex items-center gap-2'>
                              <div
                                className={cn(
                                  'size-3 rounded-full',
                                  getAnnouncementColorClass(option.value)
                                )}
                              />
                              {option.label}
                            </div>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='extra'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Extra Notes (Optional)')}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t('Additional information')}
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Optional supplementary information (max 100 characters)'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </form>
        </Form>
      </Dialog>

      <ConfirmDialog
        destructive
        open={showDeleteDialog}
        onOpenChange={setShowDeleteDialog}
        title={t('Are you sure?')}
        desc={
          deleteTarget === 'single'
            ? t('This announcement will be removed from the list.')
            : t('{{count}} announcements will be removed from the list.', {
                count: selectedIds.length,
              })
        }
        confirmText={t('Delete')}
        handleConfirm={confirmDelete}
      />
    </SettingsSection>
  )
}
