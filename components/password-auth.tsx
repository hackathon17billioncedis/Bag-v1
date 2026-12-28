'use client'

import { useState } from 'react'
import { apiUrl } from '@/lib/client-config'
import type { SessionUser } from '@/lib/auth'

type Props = {
  onSuccess: (user: SessionUser) => Promise<void> | void
  className?: string
  fullWidth?: boolean
  mode?: 'sign-in' | 'sign-up'
}

const MIN_PASSWORD_LENGTH = 8
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function PasswordAuth({ onSuccess, className, fullWidth = false, mode = 'sign-in' }: Props) {
  const isSignUp = mode === 'sign-up'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    const nextEmail = email.trim()
    if (!EMAIL_RE.test(nextEmail)) {
      setError('Please enter a valid email address.')
      return
    }
    if (!password) {
      setError('Please enter your password.')
      return
    }
    if (isSignUp) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
        return
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.')
        return
      }
    }

    setLoading(true)
    setError('')
    try {
      const response = await fetch(apiUrl('/api/auth/password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: isSignUp ? 'sign-up' : 'sign-in',
          email: nextEmail,
          password,
        }),
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string; user?: SessionUser }
      if (!response.ok) {
        throw new Error(result.error || (isSignUp ? 'Sign-up failed.' : 'Sign-in failed.'))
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

  const busyLabel = isSignUp ? 'Creating account...' : 'Signing in...'
  const submitLabel = isSignUp ? 'Create account' : 'Sign in'

  return (
    <div className={className}>
      <form className="email-input-section" onSubmit={handleSubmit}>
        <h3>{isSignUp ? 'Sign up with password' : 'Sign in with password'}</h3>
        <p className="meta-row">
          {isSignUp
            ? 'Create your account with an email and password.'
            : 'Use the password set for your account.'}
        </p>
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
            placeholder={isSignUp ? `Password (min ${MIN_PASSWORD_LENGTH} characters)` : 'Password'}
            className="control"
            autoComplete={isSignUp ? 'new-password' : 'current-password'}
            disabled={loading}
          />
          {isSignUp ? (
            <input
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="Confirm password"
              className="control"
              autoComplete="new-password"
              disabled={loading}
            />
          ) : null}
          <button
            className="button button-primary"
            type="submit"
            disabled={loading || !email || !password || (isSignUp && !confirmPassword)}
            style={fullWidth ? { width: '100%' } : undefined}
          >
            {loading ? busyLabel : submitLabel}
          </button>
        </div>
      </form>
      {error ? <div className="error-message">{error}</div> : null}
    </div>
  )
}
