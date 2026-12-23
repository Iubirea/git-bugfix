import { type RefObject, useCallback, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { SpeechRecognitionLike } from '../../types/speech'

export interface UseVoiceInputOptions {
  inputRef: RefObject<HTMLTextAreaElement | null>
  maxChars?: number
  onInsert: (nextValue: string) => void
  onError: (message: string) => void
}

export function useVoiceInput({
  inputRef,
  maxChars = 4000,
  onInsert,
  onError,
}: UseVoiceInputOptions) {
  const [listening, setListening] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [interimText, setInterimText] = useState('')

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const selectionRef = useRef<{ start: number; end: number; base: string }>({ start: 0, end: 0, base: '' })

  const applyInsertion = useCallback(
    (spoken: string): void => {
      const text = spoken.trim()
      if (!text) return
      const { start, end, base } = selectionRef.current
      const merged = (base.slice(0, start) + text + base.slice(end)).slice(0, maxChars)
      onInsert(merged)
      const nextCaret = Math.min(merged.length, start + text.length)
      requestAnimationFrame(() => {
        const el = inputRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(nextCaret, nextCaret)
        }
      })
    },
    [inputRef, maxChars, onInsert],
  )

  const startMediaFallback = useCallback(async (): Promise<void> => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError('当前浏览器不支持语音录入或麦克风录音。')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream)
      chunksRef.current = []
      recorder.ondataavailable = ev => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data)
      }
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop())
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' })
        setListening(false)
        setTranscribing(true)
        try {
          const res = await api.transcribeAudio(blob, 'zh')
          applyInsertion(res.text)
        } catch (err) {
          onError(err instanceof Error ? err.message : '语音转写失败')
        } finally {
          setTranscribing(false)
        }
      }
      recorderRef.current = recorder
      recorder.start()
      setListening(true)
    } catch {
      onError('无法访问麦克风，请检查浏览器权限。')
    }
  }, [applyInsertion, onError])

  const toggle = useCallback((): void => {
    if (listening) {
      recognitionRef.current?.stop()
      recorderRef.current?.stop()
      setListening(false)
      setInterimText('')
      return
    }
    const el = inputRef.current
    selectionRef.current = {
      start: el?.selectionStart ?? (el?.value.length ?? 0),
      end: el?.selectionEnd ?? (el?.value.length ?? 0),
      base: el?.value ?? '',
    }

    const SpeechCtor = window.SpeechRecognition ?? window.webkitSpeechRecognition
    if (!SpeechCtor) {
      void startMediaFallback()
      return
    }

    const rec = new SpeechCtor()
    rec.lang = 'zh-CN'
    rec.continuous = true
    rec.interimResults = true
    let finalTranscript = ''
    let latestTranscript = ''

    rec.onresult = ev => {
      let interim = ''
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i]
        const alt = res?.[0]?.transcript ?? ''
        if (res?.isFinal) finalTranscript += alt
        else interim += alt
      }
      const combined = finalTranscript + interim
      latestTranscript = combined
      setInterimText(combined)
    }
    rec.onerror = ev => {
      if (ev.error === 'network') {
        rec.abort()
        setListening(false)
        void startMediaFallback()
        return
      }
      setListening(false)
      setInterimText('')
      onError(`语音识别失败：${ev.error}`)
    }
    rec.onend = () => {
      setListening(false)
      setInterimText('')
      const textToInsert = (finalTranscript || latestTranscript).trim()
      if (textToInsert) {
        applyInsertion(textToInsert)
      }
    }
    recognitionRef.current = rec
    try {
      rec.start()
      setListening(true)
    } catch {
      setListening(false)
      onError('无法启动语音识别，请检查浏览器麦克风权限。')
    }
  }, [applyInsertion, inputRef, listening, onError, startMediaFallback])

  return { listening, transcribing, interimText, toggle }
}
