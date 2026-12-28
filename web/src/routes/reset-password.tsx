import { SignInPageGate } from '../features/auth/SignInPageGate.js';
import { ResetPasswordPage } from '../features/auth/ResetPasswordPage.js';

export { resetPasswordSearchSchema } from '../features/auth/ResetPasswordPage.js';

export const ResetPasswordRoute = () => <SignInPageGate needs="password"><ResetPasswordPage /></SignInPageGate>;
