export type UserRole = 'fan' | 'admin';

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface UserRecord extends SafeUser {
  passwordHash: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthResponse {
  token: string;
  user: SafeUser;
}
