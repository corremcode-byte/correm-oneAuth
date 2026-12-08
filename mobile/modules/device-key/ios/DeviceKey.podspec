Pod::Spec.new do |s|
  s.name           = 'DeviceKey'
  s.version        = '0.1.0'
  s.summary        = 'Correm OneAuth hardware-bound device key (Secure Enclave P-256)'
  s.description    = 'Generates a non-exportable EC P-256 key in the Secure Enclave and signs challenges with it after user authentication.'
  s.license        = 'UNLICENSED'
  s.author         = 'Correm'
  s.homepage       = 'https://docs.expo.dev/modules/'
  # Same minimum as ExpoModulesCore 58 (ExpoModulesCore.podspec: :ios => '16.4').
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'Security', 'LocalAuthentication'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
