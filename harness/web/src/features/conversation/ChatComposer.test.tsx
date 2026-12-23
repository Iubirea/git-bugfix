import { act, render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ChatComposer } from './ChatComposer'
import type { ModelCatalogItem, ProviderCatalogItem } from './modelReasoning'

const PROVIDERS: ProviderCatalogItem[] = [
  {
    id: 'openai',
    displayName: 'OpenAI / Codex',
    protocol: 'openai_responses',
    sources: ['codex-local'],
    authStatus: 'ready',
    defaultModelId: 'gpt-5.4',
    modelCount: 1,
  },
  {
    id: 'gemini',
    displayName: 'Google Gemini',
    protocol: 'gemini',
    sources: ['gemini-local'],
    authStatus: 'ready',
    defaultModelId: 'gemini-2.5-pro',
    modelCount: 1,
  },
]

const MODELS: ModelCatalogItem[] = [
  {
    id: 'gpt-5.4',
    providerId: 'openai',
    providerName: 'OpenAI / Codex',
    displayName: 'GPT-5.4',
    source: 'codex-local',
    contextWindow: 400000,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gemini-2.5-pro',
    providerId: 'gemini',
    providerName: 'Google Gemini',
    displayName: 'Gemini 2.5 Pro',
    source: 'gemini-local',
    contextWindow: 1048576,
    supportedReasoningEfforts: ['none', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  },
]

describe('ChatComposer dual-layer capsule & provider/model/effort linkage', () => {
  it('renders workspace context bar when idle and hides it + shows stop square when running', () => {
    const baseProps = {
      projectId: 'p1',
      projectName: 'bug fix',
      branchName: 'bugfix-harness',
      taskId: 't1',
      running: false,
      draft: '',
      files: [] as File[],
      providers: PROVIDERS,
      models: MODELS,
      providerId: 'openai',
      modelId: 'gpt-5.4',
      reasoningEffort: 'medium' as const,
      executionMode: 'auto' as const,
      contextUsage: { usedTokens: 38400, maxTokens: 400000, compactions: 0 },
      showContextUsage: true,
      sending: false,
      onDraftChange: vi.fn(),
      onAddFiles: vi.fn(),
      onRemoveFile: vi.fn(),
      onModelEffortChange: vi.fn(),
      onExecutionModeChange: vi.fn(),
      onError: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
    }

    const { rerender, container } = render(<ChatComposer {...baseProps} />)
    expect(screen.getByLabelText('工作区上下文')).toBeInTheDocument()
    expect(screen.getByText('38.4k/400k')).toBeInTheDocument()
    expect(container.textContent).not.toContain('✦')

    // Idle & empty input -> shows disabled Send button, no Stop button
    const idleSendBtn = screen.getByLabelText('发送')
    expect(idleSendBtn).toBeDisabled()
    expect(screen.queryByLabelText('停止当前运行')).not.toBeInTheDocument()

    // Idle & with input -> shows enabled Send button
    rerender(<ChatComposer {...baseProps} draft="修复空指针异常" />)
    const activeSendBtn = screen.getByLabelText('发送')
    expect(activeSendBtn).toBeEnabled()
    fireEvent.click(activeSendBtn)
    expect(baseProps.onSend).toHaveBeenCalledWith(false)

    // Switch provider -> triggers onModelEffortChange with Gemini's default model
    fireEvent.click(screen.getByTitle('当前模型厂商：OpenAI / Codex'))
    fireEvent.click(screen.getByRole('option', { name: /Google Gemini/ }))
    expect(baseProps.onModelEffortChange).toHaveBeenCalledWith({
      providerId: 'gemini',
      modelId: 'gemini-2.5-pro',
      reasoningEffort: 'medium',
    })

    // Running state with empty draft collapses top tray and shows red-square stop button instead of send button
    rerender(<ChatComposer {...baseProps} running={true} draft="" />)
    expect(screen.queryByLabelText('工作区上下文')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('发送')).not.toBeInTheDocument()
    const stopBtn = screen.getByLabelText('停止当前运行')
    expect(stopBtn).toBeInTheDocument()
    fireEvent.click(stopBtn)
    expect(baseProps.onStop).toHaveBeenCalledTimes(1)

    // Running state with user input switches back to Send button
    rerender(<ChatComposer {...baseProps} running={true} draft="补充复现步骤" />)
    expect(screen.queryByLabelText('停止当前运行')).not.toBeInTheDocument()
    const runningSendBtn = screen.getByLabelText('发送')
    expect(runningSendBtn).toBeEnabled()
    fireEvent.click(runningSendBtn)
    expect(baseProps.onSend).toHaveBeenCalledTimes(2)
  })

  it('inserts voice transcription into draft without auto-sending', () => {
    const onDraftChange = vi.fn()
    const onSend = vi.fn()
    let latestRec: {
      onresult: ((ev: unknown) => void) | null
      onend: (() => void) | null
      start: () => void
      stop: () => void
    } | null = null

    class FakeSpeechRecognition {
      lang = ''
      continuous = false
      interimResults = false
      onresult: ((ev: unknown) => void) | null = null
      onerror: ((ev: unknown) => void) | null = null
      onend: (() => void) | null = null
      start() {
        latestRec = this
      }
      stop() {
        this.onend?.()
      }
      abort() {}
    }

    const prevCtor = window.SpeechRecognition
    window.SpeechRecognition = FakeSpeechRecognition as unknown as typeof window.SpeechRecognition
    try {
      render(
        <ChatComposer
          projectId="p1"
          projectName="bug fix"
          branchName="bugfix-harness"
          taskId="t1"
          running={false}
          draft=""
          files={[]}
          providers={PROVIDERS}
          models={MODELS}
          providerId="openai"
          modelId="gpt-5.4"
          reasoningEffort="medium"
          executionMode="auto"
          contextUsage={{ usedTokens: 0, maxTokens: 400000, compactions: 0 }}
          showContextUsage={false}
          sending={false}
          onDraftChange={onDraftChange}
          onAddFiles={vi.fn()}
          onRemoveFile={vi.fn()}
          onModelEffortChange={vi.fn()}
          onExecutionModeChange={vi.fn()}
          onError={vi.fn()}
          onSend={onSend}
          onStop={vi.fn()}
        />,
      )

      fireEvent.click(screen.getByLabelText('语音录入'))
      expect(latestRec).not.toBeNull()
      act(() => {
        latestRec!.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: '请帮我排查登录超时' } }],
        })
      })
      fireEvent.click(screen.getByLabelText('停止语音录入'))

      expect(onDraftChange).toHaveBeenCalledWith('请帮我排查登录超时')
      expect(onSend).not.toHaveBeenCalled()
    } finally {
      window.SpeechRecognition = prevCtor
    }
  })

  it('hides unavailable providers/models and auto-applies provider, model, and execution mode on blur', () => {
    const onModelEffortChange = vi.fn()
    const onExecutionModeChange = vi.fn()
    const mixedProviders: ProviderCatalogItem[] = [
      ...PROVIDERS,
      {
        id: 'deepseek',
        displayName: 'DeepSeek',
        protocol: 'openai_chat',
        sources: ['platform-config'],
        authStatus: 'missing_key',
        available: false,
        defaultModelId: 'deepseek-chat',
        modelCount: 1,
      },
    ]
    const mixedModels: ModelCatalogItem[] = [
      ...MODELS,
      {
        id: 'gpt-5.4-mini',
        providerId: 'openai',
        providerName: 'OpenAI / Codex',
        displayName: 'GPT-5.4 Mini',
        source: 'codex-local',
        contextWindow: 272000,
        available: true,
        supportedReasoningEfforts: ['low', 'medium'],
        defaultReasoningEffort: 'low',
      },
      {
        id: 'deepseek-chat',
        providerId: 'deepseek',
        providerName: 'DeepSeek',
        displayName: 'DeepSeek V3',
        source: 'platform-config',
        contextWindow: 128000,
        available: false,
        supportedReasoningEfforts: [],
        defaultReasoningEffort: null,
      },
    ]

    render(
      <ChatComposer
        projectId="p1"
        projectName="bug fix"
        branchName="bugfix-harness"
        taskId="t1"
        running={false}
        draft=""
        files={[]}
        providers={mixedProviders}
        models={mixedModels}
        providerId="openai"
        modelId="gpt-5.4"
        reasoningEffort="medium"
        executionMode="auto"
        contextUsage={{ usedTokens: 0, maxTokens: 400000, compactions: 0 }}
        showContextUsage={true}
        sending={false}
        onDraftChange={vi.fn()}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onModelEffortChange={onModelEffortChange}
        onExecutionModeChange={onExecutionModeChange}
        onError={vi.fn()}
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    )

    // 1. Unavailable provider (DeepSeek) is hidden; ArrowDown + blur auto-applies Google Gemini
    const providerTrigger = screen.getByTitle('当前模型厂商：OpenAI / Codex')
    fireEvent.click(providerTrigger)
    expect(screen.queryByText('DeepSeek')).not.toBeInTheDocument()
    fireEvent.keyDown(providerTrigger.parentElement!, { key: 'ArrowDown' })
    fireEvent.blur(providerTrigger.parentElement!, { relatedTarget: document.body })
    expect(onModelEffortChange).toHaveBeenCalledWith({
      providerId: 'gemini',
      modelId: 'gemini-2.5-pro',
      reasoningEffort: 'medium',
    })
    expect(screen.queryByRole('listbox', { name: '选择模型厂商' })).not.toBeInTheDocument()

    // 2. Model dropdown ArrowDown + blur auto-applies GPT-5.4 Mini and closes
    onModelEffortChange.mockClear()
    const modelTrigger = screen.getByRole('button', { name: /GPT-5\.4/ })
    fireEvent.click(modelTrigger)
    fireEvent.keyDown(modelTrigger.parentElement!, { key: 'ArrowDown' })
    fireEvent.blur(modelTrigger.parentElement!, { relatedTarget: document.body })
    expect(onModelEffortChange).toHaveBeenCalledWith({
      providerId: 'openai',
      modelId: 'gpt-5.4-mini',
      reasoningEffort: 'medium',
    })
    expect(screen.queryByRole('dialog', { name: '选择模型与思考强度' })).not.toBeInTheDocument()

    // 3. Execution mode dropdown ArrowDown + blur auto-applies diagnose_first and closes
    const modeTrigger = screen.getByRole('button', { name: /自动执行/ })
    fireEvent.click(modeTrigger)
    fireEvent.keyDown(modeTrigger.parentElement!, { key: 'ArrowDown' })
    fireEvent.blur(modeTrigger.parentElement!, { relatedTarget: document.body })
    expect(onExecutionModeChange).toHaveBeenCalledWith('diagnose_first')
    expect(screen.queryByRole('listbox', { name: '选择执行模式' })).not.toBeInTheDocument()
  })
})
