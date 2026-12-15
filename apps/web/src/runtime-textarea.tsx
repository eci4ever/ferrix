import { useState, type ComponentProps } from 'react'
import { FieldError } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'

export function parseCommand(text: string, health = false): string[] {
  const error = health
    ? 'Health command must be a non-empty JSON array of strings.'
    : 'Command arguments must be a JSON array of strings.'
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error(error) }
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string') || (health && !value.length)) {
    throw new Error(error)
  }
  return value
}

function validationError(name: string, text: string) {
  if (name === 'environment') {
    const keys = new Set<string>()
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue
      const key = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)?.[1]
      if (!key || keys.has(key)) return 'Use one KEY=value per line with a unique variable name.'
      keys.add(key)
    }
  } else {
    try { parseCommand(text, name === 'readiness_command') }
    catch (error) { return (error as Error).message }
  }
  return ''
}

type Props = ComponentProps<typeof Textarea> & {
  id: string
  name: 'command' | 'readiness_command' | 'environment'
}

// Native invalid events also reveal the enclosing Advanced accordion.
export function RuntimeTextarea({ id, name, ...props }: Props) {
  const [error, setError] = useState('')
  return <>
    <Textarea {...props} id={id} name={name}
      aria-invalid={!!error} aria-describedby={error ? id+'-error' : undefined}
      onChange={event => {
        const field = event.currentTarget
        field.setCustomValidity(validationError(name, field.value))
        if (error) setError(field.validationMessage)
      }}
      onInvalid={event => setError(event.currentTarget.validationMessage)}
    />
    {error && <FieldError id={id+'-error'}>{error}</FieldError>}
  </>
}
