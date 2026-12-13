import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";

import { FlowcastServeStack } from "../lib/serving";

test("CloudFront serves the custom domain with its DNS-validated ACM P-384 certificate", () => {
  const app = new cdk.App({ context: { [cdk.cx_api.BUNDLING_STACKS]: [] } });
  const template = Template.fromStack(new FlowcastServeStack(app, "flowcast-serve", {
    domain: true,
    hostedZoneId: "ZTEST",
    alertTopicName: "flowcast-v2-alerts",
  }));
  const domain = "flowcast.jaismith.dev";
  const certificate = template.getResourceId("AWS::CertificateManager::Certificate", {
    Properties: {
      DomainName: domain,
      KeyAlgorithm: "EC_secp384r1",
      ValidationMethod: "DNS",
      DomainValidationOptions: [{ DomainName: domain, HostedZoneId: "ZTEST" }],
    },
  });
  template.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: {
      Aliases: [domain],
      ViewerCertificate: { AcmCertificateArn: { Ref: certificate }, SslSupportMethod: "sni-only" },
    },
  });
  template.hasOutput("CertificateArn", { Value: { Ref: certificate } });
});
