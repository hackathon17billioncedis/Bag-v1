'use client'

import { useState } from 'react'
import { apiUrl } from '@/lib/client-config'
import type { SessionUser } from '@/lib/auth'

type Props = {
  onSuccess: (user: SessionUser) => Promise<void> | void
  className?: string
  fullWidth?: boolean
}

export function PasswordAuth({ onSuccess, className, fullWidth = false }: Props) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    const nextEmail = email.trim()
    if (!nextEmail) {
      setError('Please enter your email address.')
      return
    }
    if (!password) {
      setError('Please enter your password.')
      return
    }

    setLoading(true)
    setError('')
    try {
      const response = await fetch(apiUrl('/api/auth/password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: nextEmail, password }),
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string; user?: SessionUser }
      if (!response.ok) {
        throw new Error(result.error || 'Sign-in failed.')
      }
      if (result.user) {
        await onSuccess(result.user)
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'An error occurred.')
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submit()
  }

  return (
    <div className={className}>
      <form className="email-input-section" onSubmit={handleSubmit}>
        <h3>Sign in with password</h3>
        <p className="meta-row">Use the password set for your account.</p>
        <div className="input-stack">
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="your@email.com"
            className="control"
            autoComplete="email"
            disabled={loading}
          />
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Password"
            className="control"
            autoComplete="current-password"
            disabled={loading}
          />
          <button
            className="button button-primary"
            type="submit"
            disabled={loading || !email || !password}
            style={fullWidth ? { width: '100%' } : undefined}
          >
            {loading ? 'Signing in...' : 'Sign in'}
          </button>
        </div>
      </form>
      {error ? <div className="error-message">{error}</div> : null}
    </div>
  )
}
