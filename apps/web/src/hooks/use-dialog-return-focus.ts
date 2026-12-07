import { useRef } from 'react'

export function useDialogReturnFocus(
  onOpenAutoFocus?: (event: Event) => void,
  onCloseAutoFocus?: (event: Event) => void,
) {
  const origin = useRef<HTMLElement | null>(null)

  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement
      const content = event.target
      // Programmatic dialogs may open without a Radix trigger.
      origin.current = active instanceof HTMLElement && active !== document.body
        && content instanceof Node && !content.contains(active) ? active : null
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus(event: Event) {
      onCloseAutoFocus?.(event)
      const trigger = origin.current
      origin.current = null
      if (event.defaultPrevented || !trigger) return
      // Give Radix's own trigger restoration priority.
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return
        const target = trigger.isConnected ? trigger : document.getElementById(trigger.id)
        target?.focus()
      })
    },
  }
}
