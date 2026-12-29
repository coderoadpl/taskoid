import { ForgotPasswordPage } from '../features/auth/ForgotPasswordPage.js';
import { SignInPageGate } from '../features/auth/SignInPageGate.js';

export const ForgotPasswordRoute = () => <SignInPageGate needs="email"><ForgotPasswordPage /></SignInPageGate>;
