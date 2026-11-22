import React, { forwardRef, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

function EyeIcon({ visible }) {
  if (visible) {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path
          d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M3 12s3.5-6 9-6c2.1 0 3.9.6 5.4 1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 12s-3.5 6-9 6c-2.1 0-3.9-.6-5.4-1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.9 9.9A3 3 0 0 0 12 15a3 3 0 0 0 2.1-.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 4 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const PasswordInput = forwardRef(function PasswordInput({
  className = 'input',
  disabled = false,
  ...props
}, forwardedRef) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const inputRef = useRef(null);

  return (
    <div className="password-input-wrap">
      <input
        {...props}
        ref={(node) => {
          inputRef.current = node;
          if (typeof forwardedRef === 'function') forwardedRef(node);
          else if (forwardedRef) forwardedRef.current = node;
        }}
        className={className}
        disabled={disabled}
        type={visible ? 'text' : 'password'}
      />
      <button
        type="button"
        className="password-toggle-btn"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setVisible((current) => !current);
          inputRef.current?.focus();
        }}
        disabled={disabled}
        aria-label={visible
          ? t('common.hidePassword', 'Hide password')
          : t('common.showPassword', 'Show password')}
        title={visible
          ? t('common.hidePassword', 'Hide password')
          : t('common.showPassword', 'Show password')}
      >
        <EyeIcon visible={visible} />
      </button>
    </div>
  );
});

export default PasswordInput;
