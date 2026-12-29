import { SignInPageGate } from '../features/auth/SignInPageGate.js';
import { RegisterPage } from '../features/auth/RegisterPage.js';

export const RegisterRoute = () => <SignInPageGate needs="registration"><RegisterPage /></SignInPageGate>;
