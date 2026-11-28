const { withPodfile } = require('expo/config-plugins');

const hook = '  post_install do |installer|\n';
const marker = '    # Set the minimum deployment target for Xcode 27 and later.';

module.exports = (config) => withPodfile(config, (config) => {
  const { contents } = config.modResults;
  if (contents.includes(marker)) return config;
  if (!contents.includes(hook)) {
    throw new Error('The Expo Podfile is missing its post_install hook.');
  }
  config.modResults.contents = contents.replace(hook, `${hook}${marker}
    minimum_ios = Gem::Version.new(podfile_properties['ios.deploymentTarget'] || '15.1')
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |configuration|
        version = configuration.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
        if version && Gem::Version.correct?(version) && Gem::Version.new(version) < minimum_ios
          configuration.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = minimum_ios.to_s
        end
      end
    end

`);
  return config;
});
