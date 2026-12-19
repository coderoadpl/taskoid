import { OpenSignInOnly } from '../features/auth/OpenSignInOnly.js';
import { RegisterPage } from '../features/auth/RegisterPage.js';

export const RegisterRoute = () => <OpenSignInOnly><RegisterPage /></OpenSignInOnly>;
