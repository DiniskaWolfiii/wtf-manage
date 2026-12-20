'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Box,
  Button,
  Code,
  Divider,
  Grid,
  Group,
  Loader,
  Modal,
  NavLink,
  Pagination,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertCircle,
  IconCheck,
  IconMail,
  IconRefresh,
  IconRotate,
  IconSearch,
  IconSend,
} from '@tabler/icons-react';
import type {
  EmailEventKey,
  EmailGlobalSettings,
  EmailLogEntry,
  EmailLogStatus,
  EmailPlaceholderDefinition,
  EmailSesConfigStatus,
  EmailTemplateDefaults,
  EmailTemplateRecord,
} from '@/lib/email/types';
import { notifyError, notifySuccess } from '@/lib/notify';
import { InfoTooltip } from '@/components/ui/InfoTooltip';

interface EventMeta {
  key: EmailEventKey;
  category: string;
  label: string;
  description: string;
  recipientSummary: string;
  accentColor: string;
  placeholders: EmailPlaceholderDefinition[];
  defaults: EmailTemplateDefaults;
}

interface PreviewResult {
  subject: string;
  html: string;
  text: string;
}

type EmailSubView = 'templates' | 'configuration' | 'logs';

const LOG_STATUS_COLOR: Record<EmailLogStatus, string> = {
  sent: 'teal',
  failed: 'red',
  skipped: 'yellow',
};

const SKIP_REASON_LABELS: Record<string, string> = {
  disabled_account: 'Account disabled in Keycloak',
  missing_email: 'No email address in Keycloak',
  invalid_email: 'Invalid email format',
  unverified_email: 'Email address not verified',
  user_not_found: 'Keycloak user not found',
  access_revoked: 'Recipient no longer has access to this budget',
};

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminEmailSettings() {
  const [subView, setSubView] = useState<EmailSubView>('templates');

  // Settings & SES status
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [settings, setSettings] = useState<EmailGlobalSettings>({
    enabled: true,
    senderName: '',
    replyTo: '',
  });
  const [savedSettings, setSavedSettings] = useState<EmailGlobalSettings>({
    enabled: true,
    senderName: '',
    replyTo: '',
  });
  const [sesStatus, setSesStatus] = useState<EmailSesConfigStatus | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Templates & Preview
  const [loadingTemplates, setLoadingTemplates] = useState(true);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [events, setEvents] = useState<EventMeta[]>([]);
  const [templatesByKey, setTemplatesByKey] = useState<
    Partial<Record<EmailEventKey, EmailTemplateRecord>>
  >({});
  const [selectedEventKey, setSelectedEventKey] = useState<EmailEventKey>('budget.created');

  const [draftEnabled, setDraftEnabled] = useState(true);
  const [draftSubject, setDraftSubject] = useState('');
  const [draftHeadline, setDraftHeadline] = useState('');
  const [draftBody, setDraftBody] = useState('');

  const [savingTemplate, setSavingTemplate] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resettingTemplate, setResettingTemplate] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);

  const [previewMode, setPreviewMode] = useState<'html' | 'text'>('html');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Delivery logs
  const [logs, setLogs] = useState<EmailLogEntry[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize] = useState(25);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logEventFilter, setLogEventFilter] = useState<string>('all');
  const [logStatusFilter, setLogStatusFilter] = useState<string>('all');
  const [logSearch, setLogSearch] = useState('');
  const [debouncedLogSearch, setDebouncedLogSearch] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedLogSearch(logSearch);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [logSearch]);

  const loadLogs = useCallback(
    async (pageOverride?: number) => {
      setLogsLoading(true);
      setLogsError(null);
      try {
        const params = new URLSearchParams();
        params.set('page', String(pageOverride ?? logsPage));
        params.set('pageSize', String(logsPageSize));
        if (logEventFilter !== 'all') params.set('eventKey', logEventFilter);
        if (logStatusFilter !== 'all') params.set('status', logStatusFilter);
        if (debouncedLogSearch.trim()) params.set('q', debouncedLogSearch.trim());

        const res = await fetch(`/api/admin/email/logs?${params.toString()}`, {
          cache: 'no-store',
        });
        const data = await res.json();
        if (!res.ok) {
          setLogsError(data.error || 'Failed to load email delivery logs.');
          return;
        }
        setLogs(Array.isArray(data.logs) ? data.logs : []);
        setLogsTotal(typeof data.total === 'number' ? data.total : 0);
      } catch {
        setLogsError('Network error while loading email delivery logs.');
      } finally {
        setLogsLoading(false);
      }
    },
    [logsPage, logsPageSize, logEventFilter, logStatusFilter, debouncedLogSearch]
  );

  useEffect(() => {
    let cancelled = false;

    fetch('/api/admin/email/settings', { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setConfigError(data.error || 'Failed to load email configuration.');
          return;
        }
        setConfigError(null);
        if (data.settings) {
          setSettings(data.settings);
          setSavedSettings(data.settings);
        }
        if (data.sesStatus) {
          setSesStatus(data.sesStatus);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setConfigError('Network error while loading email configuration.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingConfig(false);
        }
      });

    fetch('/api/admin/email/templates', { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setTemplatesError(data.error || 'Failed to load email templates.');
          return;
        }
        setTemplatesError(null);
        const loadedEvents: EventMeta[] = Array.isArray(data.events) ? data.events : [];
        const loadedTemplates: EmailTemplateRecord[] = Array.isArray(data.templates)
          ? data.templates
          : [];

        const map: Partial<Record<EmailEventKey, EmailTemplateRecord>> = {};
        for (const t of loadedTemplates) {
          map[t.eventKey] = t;
        }
        setEvents(loadedEvents);
        setTemplatesByKey(map);

        if (loadedEvents.length > 0) {
          const initialKey = loadedEvents[0].key;
          setSelectedEventKey(initialKey);
          const tpl = map[initialKey];
          if (tpl) {
            setDraftEnabled(tpl.enabled);
            setDraftSubject(tpl.subject);
            setDraftHeadline(tpl.headline);
            setDraftBody(tpl.body);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTemplatesError('Network error while loading email templates.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTemplates(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (subView !== 'logs') {
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams();
    params.set('page', String(logsPage));
    params.set('pageSize', String(logsPageSize));
    if (logEventFilter !== 'all') params.set('eventKey', logEventFilter);
    if (logStatusFilter !== 'all') params.set('status', logStatusFilter);
    if (debouncedLogSearch.trim()) params.set('q', debouncedLogSearch.trim());

    fetch(`/api/admin/email/logs?${params.toString()}`, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setLogsError(data.error || 'Failed to load email delivery logs.');
          return;
        }
        setLogsError(null);
        setLogs(Array.isArray(data.logs) ? data.logs : []);
        setLogsTotal(typeof data.total === 'number' ? data.total : 0);
      })
      .catch(() => {
        if (!cancelled) {
          setLogsError('Network error while loading email delivery logs.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLogsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [subView, logsPage, logsPageSize, logEventFilter, logStatusFilter, debouncedLogSearch]);

  // Sync draft fields when switching selected event
  const handleSelectEvent = (key: EmailEventKey) => {
    setSelectedEventKey(key);
    const tpl = templatesByKey[key];
    if (tpl) {
      setDraftEnabled(tpl.enabled);
      setDraftSubject(tpl.subject);
      setDraftHeadline(tpl.headline);
      setDraftBody(tpl.body);
    }
  };

  // Debounced live server-side preview rendering
  const fetchPreview = useCallback(
    async (
      eventKey: EmailEventKey,
      subject: string,
      headline: string,
      body: string
    ) => {
      if (!subject.trim() || !body.trim()) {
        return;
      }
      setLoadingPreview(true);
      try {
        const res = await fetch('/api/admin/email/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eventKey, subject, headline, body }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as PreviewResult;
        setPreview(data);
      } catch {
        // Keep last preview on transient error
      } finally {
        setLoadingPreview(false);
      }
    },
    []
  );

  useEffect(() => {
    if (loadingTemplates || !draftSubject.trim() || !draftBody.trim()) {
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchPreview(selectedEventKey, draftSubject, draftHeadline, draftBody);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    loadingTemplates,
    selectedEventKey,
    draftSubject,
    draftHeadline,
    draftBody,
    fetchPreview,
  ]);

  const selectedEvent = useMemo(
    () => events.find((e) => e.key === selectedEventKey) ?? null,
    [events, selectedEventKey]
  );

  const savedSelectedTemplate = templatesByKey[selectedEventKey] ?? null;

  const hasTemplateChanges = useMemo(() => {
    if (!savedSelectedTemplate) return false;
    return (
      draftEnabled !== savedSelectedTemplate.enabled ||
      draftSubject !== savedSelectedTemplate.subject ||
      draftHeadline !== savedSelectedTemplate.headline ||
      draftBody !== savedSelectedTemplate.body
    );
  }, [savedSelectedTemplate, draftEnabled, draftSubject, draftHeadline, draftBody]);

  const hasSettingsChanges = useMemo(
    () =>
      settings.enabled !== savedSettings.enabled ||
      settings.senderName !== savedSettings.senderName ||
      settings.replyTo !== savedSettings.replyTo,
    [settings, savedSettings]
  );

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setConfigError(null);
    try {
      const res = await fetch('/api/admin/email/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error || 'Failed to save email settings.';
        setConfigError(msg);
        notifyError(msg);
        return;
      }
      setSettings(data.settings);
      setSavedSettings(data.settings);
      if (data.sesStatus) {
        setSesStatus(data.sesStatus);
      }
      notifySuccess('Email configuration saved.');
    } catch {
      setConfigError('Network error while saving email settings.');
      notifyError('Network error while saving email settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTemplate(true);
    setTemplatesError(null);
    try {
      const res = await fetch(`/api/admin/email/templates/${encodeURIComponent(selectedEventKey)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: draftEnabled,
          subject: draftSubject,
          headline: draftHeadline,
          body: draftBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error || 'Failed to save email template.';
        setTemplatesError(msg);
        notifyError(msg);
        return;
      }
      const updated = data.template as EmailTemplateRecord;
      setTemplatesByKey((prev) => ({ ...prev, [updated.eventKey]: updated }));
      setDraftEnabled(updated.enabled);
      setDraftSubject(updated.subject);
      setDraftHeadline(updated.headline);
      setDraftBody(updated.body);
      notifySuccess('Email template saved.');
    } catch {
      setTemplatesError('Network error while saving email template.');
      notifyError('Network error while saving email template.');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleResetTemplate = async () => {
    setResettingTemplate(true);
    try {
      const res = await fetch(`/api/admin/email/templates/${encodeURIComponent(selectedEventKey)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        notifyError(data.error || 'Failed to reset email template.');
        return;
      }
      const reset = data.template as EmailTemplateRecord;
      setTemplatesByKey((prev) => ({ ...prev, [reset.eventKey]: reset }));
      setDraftEnabled(reset.enabled);
      setDraftSubject(reset.subject);
      setDraftHeadline(reset.headline);
      setDraftBody(reset.body);
      setResetConfirmOpen(false);
      notifySuccess('Template reset to defaults.');
    } catch {
      notifyError('Network error while resetting email template.');
    } finally {
      setResettingTemplate(false);
    }
  };

  const handleSendTestEmail = async () => {
    setSendingTest(true);
    try {
      const res = await fetch('/api/admin/email/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventKey: selectedEventKey,
          subject: draftSubject,
          headline: draftHeadline,
          body: draftBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notifyError(data.error || 'Failed to send test email.');
        return;
      }
      notifySuccess(`Test email sent to ${data.recipientEmail}.`);
    } catch {
      notifyError('Network error while sending test email.');
    } finally {
      setSendingTest(false);
    }
  };

  const handleInsertPlaceholder = (placeholderKey: string) => {
    const token = `{{${placeholderKey}}}`;
    const el = bodyTextareaRef.current;
    if (!el) {
      setDraftBody((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? draftBody.length;
    const end = el.selectionEnd ?? draftBody.length;
    const next = draftBody.slice(0, start) + token + draftBody.slice(end);
    setDraftBody(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const eventLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ev of events) {
      map.set(ev.key, ev.label);
    }
    return map;
  }, [events]);

  const totalLogPages = Math.max(1, Math.ceil(logsTotal / logsPageSize));

  if (loadingConfig && loadingTemplates) {
    return (
      <Paper p="xl" withBorder>
        <Group justify="center" gap="sm">
          <Loader size="sm" color="cyan" />
          <Text size="sm" c="dimmed">
            Loading email settings...
          </Text>
        </Group>
      </Paper>
    );
  }

  return (
    <>
      <Stack gap="md">
        <Group justify="space-between" wrap="wrap" gap="sm">
          <SegmentedControl
            size="xs"
            value={subView}
            onChange={(val) => setSubView(val as EmailSubView)}
            data={[
              { label: 'Templates', value: 'templates' },
              { label: 'Configuration', value: 'configuration' },
              { label: 'Delivery Log', value: 'logs' },
            ]}
          />

          <Group gap="xs">
            {sesStatus && (
              <>
                <Badge
                  color={
                    sesStatus.envEnabled && sesStatus.configured && settings.enabled
                      ? 'teal'
                      : 'yellow'
                  }
                >
                  {sesStatus.envEnabled && sesStatus.configured && settings.enabled
                    ? 'SES Active'
                    : !sesStatus.envEnabled
                    ? 'ENV Disabled'
                    : !sesStatus.configured
                    ? 'SES Incomplete'
                    : 'Paused in Portal'}
                </Badge>
                {sesStatus.redirectActive && (
                  <Badge color="yellow">Dev Redirect Active</Badge>
                )}
              </>
            )}
          </Group>
        </Group>

        {sesStatus && (!sesStatus.envEnabled || !sesStatus.configured) && (
          <Alert color="yellow" icon={<IconAlertCircle size={16} />}>
            {!sesStatus.envEnabled
              ? 'Outgoing email delivery is currently disabled via SES_ENABLED=false. You can edit and preview templates now; emails will be sent once enabled.'
              : 'SES_ENABLED is true, but required AWS SES SMTP environment variables (SES_REGION or SES_SMTP_HOST, SES_SMTP_USER, SES_SMTP_PASS, SES_FROM_EMAIL) are incomplete.'}
          </Alert>
        )}

        {sesStatus?.redirectActive && (
          <Alert color="yellow" icon={<IconAlertCircle size={16} />}>
            SES_REDIRECT_TO is active in the server environment. All outgoing emails are redirected to the configured test inbox.
          </Alert>
        )}

        {/* TEMPLATES VIEW */}
        {subView === 'templates' && (
          <Stack gap="md">
            {templatesError && (
              <Alert color="red" icon={<IconAlertCircle size={16} />}>
                {templatesError}
              </Alert>
            )}

            <Grid gap="lg" align="start">
              <Grid.Col span={{ base: 12, md: 4 }}>
                <Paper p="md" withBorder>
                  <Text size="xs" fw={600} tt="uppercase" c="dimmed" mb="xs">
                    Notification Events
                  </Text>
                  <Stack gap={4}>
                    {events.map((ev) => {
                      const tpl = templatesByKey[ev.key];
                      const active = ev.key === selectedEventKey;
                      const isEnabled = tpl ? tpl.enabled : ev.defaults.enabled;
                      return (
                        <NavLink
                          key={ev.key}
                          active={active}
                          label={ev.label}
                          description={ev.key}
                          leftSection={<IconMail size={16} />}
                          rightSection={
                            <Badge size="xs" color={isEnabled ? 'teal' : 'gray'}>
                              {isEnabled ? 'On' : 'Off'}
                            </Badge>
                          }
                          onClick={() => handleSelectEvent(ev.key)}
                        />
                      );
                    })}
                  </Stack>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, md: 8 }}>
                {selectedEvent && (
                  <Stack gap="md">
                    <Paper component="form" onSubmit={handleSaveTemplate} p="lg" withBorder>
                      <Group justify="space-between" align="center" mb="md" wrap="wrap" gap="xs">
                        <Group gap={6}>
                          <Text size="sm" fw={700}>
                            {selectedEvent.label}
                          </Text>
                          <InfoTooltip
                            label={`${selectedEvent.description} Recipients: ${selectedEvent.recipientSummary}.`}
                          />
                          {savedSelectedTemplate?.isCustomized && (
                            <Badge size="xs" color="cyan">
                              Customized
                            </Badge>
                          )}
                        </Group>
                        <Switch
                          size="xs"
                          label="Enabled"
                          checked={draftEnabled}
                          onChange={(e) => setDraftEnabled(e.currentTarget.checked)}
                        />
                      </Group>

                      <Stack gap="sm">
                        <TextInput
                          label="Subject"
                          required
                          maxLength={255}
                          value={draftSubject}
                          onChange={(e) => setDraftSubject(e.currentTarget.value)}
                        />

                        <TextInput
                          label="Headline"
                          maxLength={255}
                          value={draftHeadline}
                          onChange={(e) => setDraftHeadline(e.currentTarget.value)}
                        />

                        <Textarea
                          ref={bodyTextareaRef}
                          label="Message Body"
                          required
                          autosize
                          minRows={4}
                          maxRows={12}
                          maxLength={4000}
                          value={draftBody}
                          onChange={(e) => setDraftBody(e.currentTarget.value)}
                        />

                        <Box>
                          <Group gap={4} mb={6}>
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                              Placeholders
                            </Text>
                            <InfoTooltip label="Click a placeholder to insert it into the message body. Use **text** for bold emphasis. Details are automatically rendered in the table below." />
                          </Group>
                          <Group gap={6}>
                            {selectedEvent.placeholders.map((ph) => (
                              <Tooltip key={ph.key} label={ph.description} withArrow>
                                <Badge
                                  size="sm"
                                  color="gray"
                                  style={{ cursor: 'pointer', textTransform: 'none' }}
                                  onClick={() => handleInsertPlaceholder(ph.key)}
                                >
                                  {`{{${ph.key}}}`}
                                </Badge>
                              </Tooltip>
                            ))}
                          </Group>
                        </Box>

                        <Divider my="xs" />

                        <Group justify="space-between" wrap="wrap" gap="xs">
                          <Group gap="xs">
                            <Button
                              size="xs"
                              variant="default"
                              leftSection={<IconRotate size={14} />}
                              disabled={!savedSelectedTemplate?.isCustomized && !hasTemplateChanges}
                              onClick={() => setResetConfirmOpen(true)}
                            >
                              Reset to Default
                            </Button>
                            <Button
                              size="xs"
                              variant="light"
                              color="cyan"
                              leftSection={<IconSend size={14} />}
                              loading={sendingTest}
                              disabled={!sesStatus?.envEnabled || !sesStatus?.configured}
                              onClick={() => void handleSendTestEmail()}
                            >
                              Send Test Email
                            </Button>
                          </Group>

                          <Button
                            size="xs"
                            type="submit"
                            leftSection={<IconCheck size={14} />}
                            loading={savingTemplate}
                            disabled={!hasTemplateChanges}
                          >
                            Save Template
                          </Button>
                        </Group>
                      </Stack>
                    </Paper>

                    {/* Live Preview */}
                    <Paper p="lg" withBorder>
                      <Group justify="space-between" align="center" mb="sm" wrap="wrap" gap="xs">
                        <Group gap={6}>
                          <Text size="sm" fw={700}>
                            Live Preview
                          </Text>
                          <InfoTooltip label="Rendered on the server with sample data using the WinterFur Classic template." />
                          {loadingPreview && <Loader size={14} color="cyan" />}
                        </Group>
                        <SegmentedControl
                          size="xs"
                          value={previewMode}
                          onChange={(val) => setPreviewMode(val as 'html' | 'text')}
                          data={[
                            { label: 'HTML', value: 'html' },
                            { label: 'Plaintext', value: 'text' },
                          ]}
                        />
                      </Group>

                      {preview ? (
                        <Stack gap="xs">
                          <Group gap="xs" wrap="nowrap">
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed" style={{ flexShrink: 0 }}>
                              Subject:
                            </Text>
                            <Text size="sm" fw={600} truncate>
                              {preview.subject}
                            </Text>
                          </Group>

                          {previewMode === 'html' ? (
                            <Box
                              style={{
                                border: '1px solid var(--mantine-color-dark-4)',
                                borderRadius: 'var(--mantine-radius-sm)',
                                overflow: 'hidden',
                                backgroundColor: '#f4f6f8',
                              }}
                            >
                              <iframe
                                title="Email HTML preview"
                                srcDoc={preview.html}
                                sandbox=""
                                style={{
                                  width: '100%',
                                  height: 460,
                                  border: 0,
                                  display: 'block',
                                }}
                              />
                            </Box>
                          ) : (
                            <Code block style={{ whiteSpace: 'pre-wrap' }}>
                              {preview.text}
                            </Code>
                          )}
                        </Stack>
                      ) : (
                        <Text size="xs" c="dimmed">
                          Enter a subject and message body to preview the rendered email.
                        </Text>
                      )}
                    </Paper>
                  </Stack>
                )}
              </Grid.Col>
            </Grid>
          </Stack>
        )}

        {/* CONFIGURATION VIEW */}
        {subView === 'configuration' && (
          <Stack gap="md">
            {configError && (
              <Alert color="red" icon={<IconAlertCircle size={16} />}>
                {configError}
              </Alert>
            )}

            <Grid gap="lg" align="start">
              <Grid.Col span={{ base: 12, md: 6 }}>
                <Paper p="lg" withBorder>
                  <Group gap={6} mb="md">
                    <Text size="sm" fw={700}>
                      AWS SES Environment Status
                    </Text>
                    <InfoTooltip label="Configured via server environment variables. Credentials are never exposed to the browser." />
                  </Group>

                  <Table.ScrollContainer minWidth={320}>
                    <Table>
                      <Table.Tbody>
                        <Table.Tr>
                          <Table.Td>
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                              SES_ENABLED
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            <Badge color={sesStatus?.envEnabled ? 'teal' : 'gray'}>
                              {sesStatus?.envEnabled ? 'Enabled' : 'Disabled'}
                            </Badge>
                          </Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                          <Table.Td>
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                              Credentials &amp; Config
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            <Badge color={sesStatus?.configured ? 'teal' : 'yellow'}>
                              {sesStatus?.configured ? 'Configured' : 'Incomplete'}
                            </Badge>
                          </Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                          <Table.Td>
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                              AWS Region
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            <Text size="sm" fw={600}>
                              {sesStatus?.region ?? '—'}
                            </Text>
                          </Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                          <Table.Td>
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                              SMTP Endpoint
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            <Text size="sm" fw={600}>
                              {sesStatus?.smtpHost
                                ? `${sesStatus.smtpHost}:${sesStatus.smtpPort ?? 587}`
                                : '—'}
                            </Text>
                          </Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                          <Table.Td>
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                              From Address
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            <Text size="sm" fw={600}>
                              {sesStatus?.fromEmail ?? '—'}
                            </Text>
                          </Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                          <Table.Td>
                            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                              Dev Redirect
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            <Badge color={sesStatus?.redirectActive ? 'yellow' : 'gray'}>
                              {sesStatus?.redirectActive ? 'Active' : 'Off'}
                            </Badge>
                          </Table.Td>
                        </Table.Tr>
                      </Table.Tbody>
                    </Table>
                  </Table.ScrollContainer>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, md: 6 }}>
                <Paper component="form" onSubmit={handleSaveSettings} p="lg" withBorder>
                  <Group gap={6} mb="md">
                    <Text size="sm" fw={700}>
                      Portal Email Settings
                    </Text>
                    <InfoTooltip label="Controls outgoing email behavior without restarting the server." />
                  </Group>

                  <Stack gap="md">
                    <Switch
                      label="Enable Outgoing Emails"
                      checked={settings.enabled}
                      onChange={(e) => {
                        const checked = e.currentTarget.checked;
                        setSettings((prev) => ({
                          ...prev,
                          enabled: checked,
                        }));
                      }}
                    />

                    <TextInput
                      label="Sender Display Name Override"
                      placeholder={sesStatus?.fromName || 'WinterFur Manage'}
                      maxLength={120}
                      value={settings.senderName}
                      onChange={(e) => {
                        const value = e.currentTarget.value;
                        setSettings((prev) => ({
                          ...prev,
                          senderName: value,
                        }));
                      }}
                    />

                    <TextInput
                      label="Reply-To Address (Optional)"
                      placeholder="accounting@winterfur.org"
                      maxLength={190}
                      value={settings.replyTo}
                      onChange={(e) => {
                        const value = e.currentTarget.value;
                        setSettings((prev) => ({
                          ...prev,
                          replyTo: value,
                        }));
                      }}
                    />

                    <Group justify="flex-end">
                      <Button
                        size="xs"
                        type="submit"
                        leftSection={<IconCheck size={14} />}
                        loading={savingSettings}
                        disabled={!hasSettingsChanges}
                      >
                        Save Configuration
                      </Button>
                    </Group>
                  </Stack>
                </Paper>
              </Grid.Col>
            </Grid>
          </Stack>
        )}

        {/* DELIVERY LOG VIEW */}
        {subView === 'logs' && (
          <Stack gap="md">
            {logsError && (
              <Alert color="red" icon={<IconAlertCircle size={16} />}>
                {logsError}
              </Alert>
            )}

            <Paper p="lg" withBorder>
              <Group justify="space-between" mb="md" wrap="wrap" gap="sm">
                <Group gap="xs" wrap="wrap">
                  <Select
                    size="xs"
                    w={190}
                    aria-label="Filter by event"
                    value={logEventFilter}
                    onChange={(val) => {
                      setLogEventFilter(val || 'all');
                      setLogsPage(1);
                    }}
                    data={[
                      { value: 'all', label: 'All Events' },
                      ...events.map((ev) => ({ value: ev.key, label: ev.label })),
                    ]}
                  />
                  <Select
                    size="xs"
                    w={140}
                    aria-label="Filter by status"
                    value={logStatusFilter}
                    onChange={(val) => {
                      setLogStatusFilter(val || 'all');
                      setLogsPage(1);
                    }}
                    data={[
                      { value: 'all', label: 'All Statuses' },
                      { value: 'sent', label: 'Sent' },
                      { value: 'failed', label: 'Failed' },
                      { value: 'skipped', label: 'Skipped' },
                    ]}
                  />
                  <TextInput
                    size="xs"
                    w={220}
                    placeholder="Search recipient or subject..."
                    leftSection={<IconSearch size={14} />}
                    value={logSearch}
                    onChange={(e) => {
                      setLogSearch(e.currentTarget.value);
                      setLogsPage(1);
                    }}
                  />
                </Group>

                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconRefresh size={14} />}
                  loading={logsLoading}
                  onClick={() => void loadLogs()}
                >
                  Refresh
                </Button>
              </Group>

              {logsLoading && logs.length === 0 ? (
                <Group justify="center" py="lg" gap="sm">
                  <Loader size="sm" color="cyan" />
                  <Text size="sm" c="dimmed">
                    Loading delivery log...
                  </Text>
                </Group>
              ) : logs.length === 0 ? (
                <Text size="xs" c="dimmed" py="sm">
                  No email delivery records found.
                </Text>
              ) : (
                <>
                  <Table.ScrollContainer minWidth={760}>
                    <Table>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Time</Table.Th>
                          <Table.Th>Event</Table.Th>
                          <Table.Th>Recipient</Table.Th>
                          <Table.Th>Status</Table.Th>
                          <Table.Th>Details</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {logs.map((entry) => {
                          const detailText =
                            entry.status === 'sent'
                              ? entry.sesMessageId
                                ? `SES ID: ${entry.sesMessageId}`
                                : 'Delivered'
                              : entry.status === 'skipped'
                              ? (entry.skipReason && SKIP_REASON_LABELS[entry.skipReason]) ||
                                entry.skipReason ||
                                'Skipped'
                              : entry.errorMessage || 'Delivery failed';

                          return (
                            <Table.Tr key={entry.id}>
                              <Table.Td>
                                <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                                  {formatDateTime(entry.createdAt)}
                                </Text>
                              </Table.Td>
                              <Table.Td>
                                <Group gap={6} wrap="nowrap">
                                  <Text size="sm" fw={600}>
                                    {eventLabelMap.get(entry.eventKey) ?? entry.eventKey}
                                  </Text>
                                  {entry.isTest && (
                                    <Badge size="xs" color="cyan">
                                      Test
                                    </Badge>
                                  )}
                                </Group>
                              </Table.Td>
                              <Table.Td>
                                <Stack gap={0}>
                                  <Text size="sm" fw={600}>
                                    {entry.recipientUsername || '—'}
                                  </Text>
                                  <Text size="xs" c="dimmed">
                                    {entry.recipientEmail || '—'}
                                  </Text>
                                </Stack>
                              </Table.Td>
                              <Table.Td>
                                <Badge color={LOG_STATUS_COLOR[entry.status]}>
                                  {entry.status}
                                </Badge>
                              </Table.Td>
                              <Table.Td>
                                <Text size="xs" c="dimmed" lineClamp={2} maw={320}>
                                  {detailText}
                                </Text>
                              </Table.Td>
                            </Table.Tr>
                          );
                        })}
                      </Table.Tbody>
                    </Table>
                  </Table.ScrollContainer>

                  {totalLogPages > 1 && (
                    <Group justify="flex-end" mt="md">
                      <Pagination
                        size="xs"
                        total={totalLogPages}
                        value={logsPage}
                        onChange={(p) => setLogsPage(p)}
                      />
                    </Group>
                  )}
                </>
              )}
            </Paper>
          </Stack>
        )}
      </Stack>

      <Modal
        opened={resetConfirmOpen}
        onClose={() => setResetConfirmOpen(false)}
        title="Reset Email Template"
      >
        <Stack gap="md">
          <Text size="sm">
            Reset <strong>{selectedEvent?.label}</strong> back to its default subject, headline, and message body?
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button
              variant="default"
              size="xs"
              onClick={() => setResetConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              color="red"
              size="xs"
              loading={resettingTemplate}
              onClick={() => void handleResetTemplate()}
            >
              Reset to Default
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
