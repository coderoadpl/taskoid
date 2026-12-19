import { OpenSignInOnly } from '../features/auth/OpenSignInOnly.js';
import { ResetPasswordPage } from '../features/auth/ResetPasswordPage.js';

export { resetPasswordSearchSchema } from '../features/auth/ResetPasswordPage.js';

export const ResetPasswordRoute = () => <OpenSignInOnly><ResetPasswordPage /></OpenSignInOnly>;
