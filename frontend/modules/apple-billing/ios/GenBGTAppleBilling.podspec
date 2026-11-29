Pod::Spec.new do |s|
  s.name = 'GenBGTAppleBilling'
  s.version = '1.0.0'
  s.summary = 'StoreKit integration for GenBGT'
  s.homepage = 'https://genbgt.com'
  s.license = { :type => 'Proprietary' }
  s.author = 'GenBGT'
  s.source = { :git => '' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
