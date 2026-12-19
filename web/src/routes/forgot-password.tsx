import { ForgotPasswordPage } from '../features/auth/ForgotPasswordPage.js';
import { OpenSignInOnly } from '../features/auth/OpenSignInOnly.js';

export const ForgotPasswordRoute = () => <OpenSignInOnly><ForgotPasswordPage /></OpenSignInOnly>;
