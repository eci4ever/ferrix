import { Link } from '@tanstack/react-router'

export function DocumentationLink({ topic, children }: { topic: string; children: React.ReactNode }) {
  return <Link to="/documentation" search={{ topic }} className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">{children}</Link>
}
