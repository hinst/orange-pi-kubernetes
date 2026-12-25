<?php
require_once('plugins/login-password-less.php');

$password = getenv('ADMINER_LOGIN_PASSWORD');
if ($password === false || $password === '') {
    throw new RuntimeException('Missing Adminer login password');
}

return new AdminerLoginPasswordLess(password_hash($password, PASSWORD_DEFAULT));
