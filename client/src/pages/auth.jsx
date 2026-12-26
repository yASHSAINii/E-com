import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useForgotPassword, useLogin, useRegister, useResendCode, useResetPassword, useVerifyEmail } from '../api/hooks.js';
import { Field, Form } from '../components/ui.jsx';

const Email = (props) => <Field label="Email" name="email" type="email" required autoComplete="email" {...props} />;
const NewPassword = () => <Field label="Password (at least 10 characters)" name="password" type="password" required minLength={10} maxLength={128} autoComplete="new-password" />;
const Code = () => <Field label="6-digit code from the email" name="code" required pattern="\d{6}" inputMode="numeric" autoComplete="one-time-code" />;
/** Where the customer wanted to go before signing in */
const useBack = () => { const { state } = useLocation(); return { from: state?.from ?? '/', email: state?.email }; };

export function Login() {
  const login = useLogin(), navigate = useNavigate(), { from, email } = useBack();
  return (
    <>
      <h1>Sign in</h1>
      <Form action={login} submit="Sign in" onSubmit={(b) => login.mutate(b, {
        onSuccess: () => navigate(from, { replace: true }),
        onError: (err) => { if (err.code === 'EMAIL_NOT_VERIFIED') navigate('/verify-email', { state: { from, email: b.email, resend: true } }); },
      })}>
        <Email defaultValue={email} />
        <Field label="Password" name="password" type="password" required autoComplete="current-password" />
      </Form>
      <p><Link to="/forgot-password">Forgot your password?</Link> · <Link to="/register" state={{ from }}>Create an account</Link></p>
    </>
  );
}

export function Register() {
  const register = useRegister(), navigate = useNavigate(), { from } = useBack();
  return (
    <>
      <h1>Create an account</h1>
      <Form action={register} submit="Register" onSubmit={(b) => register.mutate(b, { onSuccess: () => navigate('/verify-email', { state: { from, email: b.email } }) })}>
        <Field label="First name" name="first_name" required maxLength={50} autoComplete="given-name" />
        <Field label="Last name" name="last_name" required maxLength={50} autoComplete="family-name" />
        <Email />
        <Field label="Mobile number (needed for paying online)" name="ph_no" type="tel" autoComplete="tel" />
        <label className="check"><input type="checkbox" name="whatsapp_opt_in" /> Send me order updates on WhatsApp</label>
        <NewPassword />
      </Form>
    </>
  );
}

export function VerifyEmail() {
  const verify = useVerifyEmail(), resend = useResendCode(), navigate = useNavigate(), { from, email } = useBack();
  const [address, setAddress] = useState(email ?? '');
  return (
    <>
      <h1>Confirm your email address</h1>
      <Form action={verify} submit="Confirm" onSubmit={(b) => verify.mutate(b, { onSuccess: () => navigate(from, { replace: true }) })}>
        <Email value={address} onChange={(e) => setAddress(e.target.value)} />
        <Code />
      </Form>
      <button className="link" disabled={!address || resend.isPending} onClick={() => resend.mutate(address)}>Send a new code</button>
      <p>{resend.data?.message ?? resend.error?.message}</p>
    </>
  );
}

export function ForgotPassword() {
  const forgot = useForgotPassword(), reset = useResetPassword(), navigate = useNavigate();
  const [email, setEmail] = useState(null);
  if (!email) {
    return (
      <>
        <h1>Forgot your password?</h1>
        <Form action={forgot} submit="Send me a code" onSubmit={(b) => forgot.mutate(b.email, { onSuccess: () => setEmail(b.email) })}><Email /></Form>
      </>
    );
  }
  return (
    <>
      <h1>Choose a new password</h1>
      <p>{forgot.data?.message}</p>
      <Form action={reset} submit="Change password" onSubmit={(b) => reset.mutate({ ...b, email }, { onSuccess: () => navigate('/login', { state: { email } }) })}>
        <Code /><NewPassword />
      </Form>
    </>
  );
}
