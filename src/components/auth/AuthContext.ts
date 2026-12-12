import { createContext, useContext } from 'react'

export type AuthContextType = {
  /** The signed-in user, as the server returned it. Always set inside RequireAuth. */
  user: any
  /** Replace the signed-in user (after a profile change, an approval, or a real account switch). */
  setUser: (user: any) => void
}

export const AuthContext = createContext<AuthContextType | null>(null)

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <RequireAuth>')
  return ctx
}
