import React, { useState } from 'react';
import { BellRing, ChevronDown, ChevronUp, Eye, MousePointer2, Trash2 } from 'lucide-react';
import ContentEditor from './ContentEditor';
import TargetingRules from './TargetingRules';
import UIConfig from './UIConfig';

const workflowSteps = [
  {
    key: 'channel',
    label: 'Kanal',
    description: 'Nerede görünecek?',
    icon: Eye,
    tabs: ['ui']
  },
  {
    key: 'content',
    label: 'İçerik',
    description: 'Ne gösterilecek?',
    icon: BellRing,
    tabs: ['content']
  },
  {
    key: 'behavior',
    label: 'Davranış',
    description: 'Ne zaman ve kime?',
    icon: MousePointer2,
    tabs: ['targeting', 'schedule', 'frequency']
  }
];

const tabLabels = {
  content: 'İçerik',
  targeting: 'Hedefleme',
  ui: 'Kanal & UI',
  schedule: 'Zamanlama',
  frequency: 'Frekans'
};

function getActiveStep(activeTab) {
  return workflowSteps.find((step) => step.tabs.includes(activeTab))?.key || 'content';
}

function toEditorContent(experience = {}) {
  if (experience.content) {
    return experience.content;
  }

  const payload = experience.payload || {};
  switch (experience.contentType) {
    case 'html':
      return { type: 'html', html: payload.html || '' };
    case 'form':
      return {
        type: 'form',
        formId: payload.formId || '',
        title: payload.title || '',
        submitText: payload.submitText || '',
        data: payload.data || {}
      };
    case 'component':
      return { type: 'component', componentId: payload.componentId || '', data: payload.data || {} };
    case 'external':
      return { type: 'external', externalUrl: payload.externalUrl || '', data: payload.data || {} };
    case 'image':
      return { type: 'image', imageUrl: payload.imageUrl || '', alt: payload.alt || '', cta: payload.cta };
    case 'video':
      return { type: 'video', videoUrl: payload.videoUrl || '', autoplay: payload.autoplay, controls: payload.controls };
    case 'text':
    default:
      return {
        type: 'text',
        title: payload.title || '',
        message: payload.message || '',
        cta: payload.cta || {}
      };
  }
}

function toExperienceContent(content = {}) {
  switch (content.type) {
    case 'html':
      return {
        contentType: 'html',
        payload: {
          html: content.html || '',
          data: content.data || undefined
        }
      };
    case 'form':
      return {
        contentType: 'form',
        payload: {
          formId: content.formId || undefined,
          title: content.title || undefined,
          submitText: content.submitText || undefined,
          data: content.data || undefined
        }
      };
    case 'component':
      return {
        contentType: 'component',
        payload: {
          componentId: content.componentId || '',
          data: content.data || undefined
        }
      };
    case 'external':
      return {
        contentType: 'external',
        payload: {
          externalUrl: content.externalUrl || '',
          data: content.data || undefined
        }
      };
    case 'image':
      return {
        contentType: 'image',
        payload: {
          imageUrl: content.imageUrl || '',
          alt: content.alt || '',
          cta: content.cta || undefined
        }
      };
    case 'video':
      return {
        contentType: 'video',
        payload: {
          videoUrl: content.videoUrl || '',
          autoplay: Boolean(content.autoplay),
          controls: content.controls !== false
        }
      };
    case 'text':
    default:
      return {
        contentType: 'text',
        payload: {
          title: content.title || '',
          message: content.message || '',
          cta: content.cta || undefined
        }
      };
  }
}

function toEditorTargeting(experience = {}) {
  if (experience.targeting) {
    return experience.targeting;
  }

  const rules = experience.rules || {};
  return {
    paths: rules.paths || [],
    locale: rules.locales || [],
    device: rules.devices || [],
    browser: rules.browsers || [],
    os: rules.os || [],
    requireAuth: rules.authenticated,
    roles: rules.roles || [],
    tags: rules.userTags || [],
    featureFlags: rules.requiredFlags || [],
    query: rules.query || {},
    referrer: rules.referrers || []
  };
}

function toRulesFromTargeting(targeting = {}, currentRules = {}) {
  return {
    ...currentRules,
    paths: targeting.paths || [],
    locales: targeting.locale || [],
    devices: targeting.device || [],
    browsers: targeting.browser || [],
    os: targeting.os || [],
    authenticated: targeting.requireAuth,
    roles: targeting.roles || [],
    userTags: targeting.tags || [],
    requiredFlags: targeting.featureFlags || [],
    query: targeting.query || {},
    referrers: targeting.referrer || []
  };
}

function toEditorFrequency(frequency = {}) {
  return {
    session: frequency.session ?? frequency.maxPerSession ?? '',
    daily: frequency.daily ?? frequency.maxPerDay ?? '',
    weekly: frequency.weekly ?? frequency.maxPerWeek ?? '',
    monthly: frequency.monthly ?? frequency.maxPerMonth ?? '',
    total: frequency.total ?? frequency.maxTotal ?? '',
    capKey: frequency.capKey || '',
    resetOnConversion: Boolean(frequency.resetOnConversion)
  };
}

function toRulesFrequency(frequency = {}) {
  return {
    maxPerSession: frequency.session || frequency.maxPerSession || undefined,
    maxPerDay: frequency.daily || frequency.maxPerDay || undefined,
    maxPerWeek: frequency.weekly || undefined,
    maxPerMonth: frequency.monthly || undefined,
    maxTotal: frequency.total || frequency.maxTotal || undefined,
    capKey: frequency.capKey || undefined,
    resetOnConversion: Boolean(frequency.resetOnConversion)
  };
}

export default function ExperienceBuilder({
  experience,
  index,
  onUpdate,
  onDelete,
  canDelete
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [activeTab, setActiveTab] = useState('content');
  const activeStep = getActiveStep(activeTab);

  const handleUpdate = (field, value) => {
    onUpdate({
      ...experience,
      [field]: value
    });
  };

  return (
    <div className="rounded-lg border border-gray-200">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-gray-600 hover:bg-white hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            aria-label={collapsed ? 'Varyantı aç' : 'Varyantı kapat'}
          >
            {collapsed ? <ChevronDown size={20} /> : <ChevronUp size={20} />}
          </button>

          <div className="min-w-0 flex-1">
            <input
              type="text"
              value={experience.name}
              onChange={(e) => handleUpdate('name', e.target.value)}
              className="w-full min-w-0 truncate border-none bg-transparent px-0 text-base font-semibold text-gray-900 focus:outline-none focus:ring-0 sm:text-sm"
              placeholder="Varyant adı"
            />
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2 pl-12 sm:justify-end sm:pl-0">
          <div className="flex items-center gap-2 rounded-md border border-gray-200 bg-white px-2 py-1.5">
            <label className="whitespace-nowrap text-xs font-medium text-gray-500 sm:text-sm">Weight</label>
            <input
              type="number"
              value={experience.weight}
              onChange={(e) => handleUpdate('weight', parseInt(e.target.value))}
              min="0"
              max="100"
              className="h-8 w-16 rounded border border-gray-300 px-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          <div className="flex items-center gap-2 rounded-md border border-gray-200 bg-white px-2 py-1.5">
            <label className="whitespace-nowrap text-xs font-medium text-gray-500 sm:text-sm">Priority</label>
            <input
              type="number"
              value={experience.priority}
              onChange={(e) => handleUpdate('priority', parseInt(e.target.value))}
              min="0"
              max="100"
              className="h-8 w-16 rounded border border-gray-300 px-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          <select
            value={experience.status}
            onChange={(e) => handleUpdate('status', e.target.value)}
            className="h-11 min-w-[112px] rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="active">Active</option>
            <option value="paused">Paused</option>
          </select>

          {canDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-red-600 hover:bg-red-50 hover:text-red-900 focus:outline-none focus:ring-2 focus:ring-red-500"
              title="Varyantı sil"
              aria-label="Varyantı sil"
            >
              <Trash2 size={18} />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {!collapsed && (
        <div className="p-4">
          <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            {workflowSteps.map((step) => {
              const Icon = step.icon;
              const isActive = activeStep === step.key;
              return (
                <button
                  key={step.key}
                  type="button"
                  onClick={() => setActiveTab(step.tabs[0])}
                  className={`flex items-start gap-3 rounded-lg border p-3 text-left transition ${
                    isActive
                      ? 'border-slate-900 bg-slate-950 text-white'
                      : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  <Icon size={18} className={isActive ? 'text-white' : 'text-gray-500'} />
                  <span>
                    <span className="block text-sm font-semibold">{step.label}</span>
                    <span className={`mt-0.5 block text-xs ${isActive ? 'text-slate-200' : 'text-gray-500'}`}>
                      {step.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Tabs */}
          <div className="mb-4 border-b border-gray-200">
            <nav className="flex gap-4 overflow-x-auto">
              {['content', 'targeting', 'ui', 'schedule', 'frequency'].map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`whitespace-nowrap border-b-2 px-1 pb-2 text-sm font-medium capitalize ${
                    activeTab === tab
                      ? 'border-blue-600 text-blue-600'
                      : 'border-transparent text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {tabLabels[tab] || tab}
                </button>
              ))}
            </nav>
          </div>

          {/* Tab Content */}
          <div>
            {activeTab === 'content' && (
              <ContentEditor
                content={toEditorContent(experience)}
                onChange={(content) => onUpdate({
                  ...experience,
                  ...toExperienceContent(content),
                  content
                })}
              />
            )}

            {activeTab === 'targeting' && (
              <TargetingRules
                targeting={toEditorTargeting(experience)}
                onChange={(targeting) => onUpdate({
                  ...experience,
                  targeting,
                  rules: toRulesFromTargeting(targeting, experience.rules)
                })}
              />
            )}

            {activeTab === 'ui' && (
              <UIConfig
                ui={experience.ui}
                trigger={experience.trigger || experience.rules?.trigger}
                onUIChange={(ui) => handleUpdate('ui', ui)}
                onTriggerChange={(trigger) => onUpdate({
                  ...experience,
                  trigger,
                  rules: {
                    ...(experience.rules || {}),
                    trigger
                  }
                })}
              />
            )}

            {activeTab === 'schedule' && (
              <ScheduleConfig
                schedule={experience.rules?.schedule || experience.schedule}
                onChange={(schedule) => onUpdate({
                  ...experience,
                  schedule,
                  rules: {
                    ...(experience.rules || {}),
                    schedule
                  }
                })}
              />
            )}

            {activeTab === 'frequency' && (
              <FrequencyConfig
                frequencyCap={toEditorFrequency(experience.rules?.frequency || experience.frequencyCap)}
                conversionGoals={experience.conversions?.goals}
                onFrequencyChange={(frequencyCap) => onUpdate({
                  ...experience,
                  frequencyCap,
                  rules: {
                    ...(experience.rules || {}),
                    frequency: toRulesFrequency(frequencyCap)
                  }
                })}
                onGoalsChange={(goals) => handleUpdate('conversions', { enabled: true, ...experience.conversions, goals })}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// datetime-local inputs read and write the time of the browser
function toLocalInputValue(value) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const timezones = Intl.supportedValuesOf?.('timeZone') || [];

// Schedule Config Component
function ScheduleConfig({ schedule = {}, onChange }) {
  const handleUpdate = (field, value) => {
    onChange({
      timezone: browserTimezone,
      ...schedule,
      [field]: value
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Start Date
          </label>
          <input
            type="datetime-local"
            value={schedule.startAt ? toLocalInputValue(schedule.startAt) : ''}
            onChange={(e) => handleUpdate('startAt', e.target.value ? new Date(e.target.value).toISOString() : undefined)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            End Date
          </label>
          <input
            type="datetime-local"
            value={schedule.endAt ? toLocalInputValue(schedule.endAt) : ''}
            onChange={(e) => handleUpdate('endAt', e.target.value ? new Date(e.target.value).toISOString() : undefined)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
          />
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Days of Week
        </label>
        <div className="flex gap-2">
          {[
            ['Sun', 0],
            ['Mon', 1],
            ['Tue', 2],
            ['Wed', 3],
            ['Thu', 4],
            ['Fri', 5],
            ['Sat', 6]
          ].map(([day, value]) => (
            <button
              key={day}
              onClick={() => {
                const daysOfWeek = schedule.daysOfWeek || [];
                const newDays = daysOfWeek.includes(value)
                  ? daysOfWeek.filter(d => d !== value)
                  : [...daysOfWeek, value];
                handleUpdate('daysOfWeek', newDays);
              }}
              className={`px-3 py-2 rounded-lg text-sm font-medium ${
                (schedule.daysOfWeek || []).includes(value)
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-100 text-gray-600'
              }`}
            >
              {day}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Timezone
        </label>
        <select
          value={schedule.timezone || browserTimezone}
          onChange={(e) => handleUpdate('timezone', e.target.value)}
          className="w-full px-3 py-2 border border-gray-300 rounded-lg"
        >
          {[...new Set([schedule.timezone || browserTimezone, 'UTC', ...timezones])].map((zone) => (
            <option key={zone} value={zone}>{zone}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

// Frequency Config Component
function FrequencyConfig({ frequencyCap = {}, conversionGoals = [], onFrequencyChange, onGoalsChange }) {
  const handleFrequencyUpdate = (field, value) => {
    onFrequencyChange({
      ...frequencyCap,
      [field]: value
    });
  };

  const handleGoalUpdate = (index, changes) => {
    onGoalsChange(conversionGoals.map((goal, i) => (i === index ? { ...goal, ...changes } : goal)));
  };

  const handleAddGoal = () => {
    onGoalsChange([
      ...conversionGoals,
      { name: '', type: 'ctaClick', value: 1 }
    ]);
  };

  return (
    <div className="space-y-6">
      {/* Frequency Cap */}
      <div>
        <h3 className="text-sm font-medium text-gray-900 mb-3">Frequency Cap</h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-5">
          <div>
            <label className="block text-sm text-gray-600 mb-2">Per Session</label>
            <input
              type="number"
              value={frequencyCap.session || ''}
              onChange={(e) => handleFrequencyUpdate('session', parseInt(e.target.value) || null)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              placeholder="Unlimited"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-600 mb-2">Per Day</label>
            <input
              type="number"
              value={frequencyCap.daily || ''}
              onChange={(e) => handleFrequencyUpdate('daily', parseInt(e.target.value) || null)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              placeholder="Unlimited"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-600 mb-2">Per Week</label>
            <input
              type="number"
              value={frequencyCap.weekly || ''}
              onChange={(e) => handleFrequencyUpdate('weekly', parseInt(e.target.value) || null)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              placeholder="Unlimited"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-600 mb-2">Per Month</label>
            <input
              type="number"
              value={frequencyCap.monthly || ''}
              onChange={(e) => handleFrequencyUpdate('monthly', parseInt(e.target.value) || null)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              placeholder="Unlimited"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-600 mb-2">Total</label>
            <input
              type="number"
              value={frequencyCap.total || ''}
              onChange={(e) => handleFrequencyUpdate('total', parseInt(e.target.value) || null)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              placeholder="Unlimited"
            />
          </div>
        </div>

        <div className="mt-4">
          <label className="block text-sm text-gray-600 mb-2">Cap Key (optional)</label>
          <input
            type="text"
            value={frequencyCap.capKey || ''}
            onChange={(e) => handleFrequencyUpdate('capKey', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
            placeholder="custom-cap-key"
          />
          <p className="text-xs text-gray-500 mt-1">Use same key across variants for shared frequency cap</p>
        </div>
      </div>

      {/* Conversion Goals */}
      <div>
        <div className="flex justify-between items-center mb-3">
          <h3 className="text-sm font-medium text-gray-900">Conversion Goals</h3>
          <button
            onClick={handleAddGoal}
            className="text-sm text-blue-600 hover:text-blue-700"
          >
            + Add Goal
          </button>
        </div>

        <div className="space-y-2">
          {conversionGoals.map((goal, index) => (
            <div key={index} className="flex items-center gap-2 p-3 bg-gray-50 rounded-lg">
              <input
                type="text"
                value={goal.name || ''}
                onChange={(e) => {
                  handleGoalUpdate(index, { name: e.target.value });
                }}
                className="flex-1 px-3 py-1 border border-gray-300 rounded"
                placeholder="Goal name"
              />
              
              <select
                value={goal.type}
                onChange={(e) => {
                  handleGoalUpdate(index, { type: e.target.value });
                }}
                className="px-3 py-1 border border-gray-300 rounded"
              >
                <option value="ctaClick">Click</option>
                <option value="formSubmit">Submit</option>
                <option value="custom">Custom</option>
              </select>

              <button
                onClick={() => {
                  onGoalsChange(conversionGoals.filter((_, i) => i !== index));
                }}
                className="text-red-600 hover:text-red-900"
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
