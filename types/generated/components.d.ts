import type { Schema, Struct } from '@strapi/strapi';

export interface GalleryBusinessQuestion extends Struct.ComponentSchema {
  collectionName: 'components_gallery_business_questions';
  info: {
    displayName: 'Business question';
  };
  attributes: {
    question: Schema.Attribute.Text &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        maxLength: 500;
      }>;
  };
}

export interface GalleryMetricInput extends Struct.ComponentSchema {
  collectionName: 'components_gallery_metric_inputs';
  info: {
    displayName: 'Metric input';
  };
  attributes: {
    description: Schema.Attribute.Text;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    type: Schema.Attribute.Enumeration<['number', 'string', 'date', 'boolean']>;
  };
}

export interface GalleryMetricQuestion extends Struct.ComponentSchema {
  collectionName: 'components_gallery_metric_questions';
  info: {
    displayName: 'Metric question';
  };
  attributes: {
    question: Schema.Attribute.Text & Schema.Attribute.Required;
  };
}

export interface GalleryMetricSource extends Struct.ComponentSchema {
  collectionName: 'components_gallery_metric_sources';
  info: {
    displayName: 'Metric source';
  };
  attributes: {
    notes: Schema.Attribute.Text;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    url: Schema.Attribute.String;
  };
}

export interface SharedBanner extends Struct.ComponentSchema {
  collectionName: 'components_shared_banners';
  info: {
    displayName: 'banner';
    icon: 'layout';
  };
  attributes: {
    banner_img: Schema.Attribute.Media<
      'images' | 'files' | 'videos' | 'audios'
    >;
    button: Schema.Attribute.String;
    button_caption: Schema.Attribute.String;
    button_link: Schema.Attribute.String;
    desc: Schema.Attribute.String;
    h1: Schema.Attribute.String & Schema.Attribute.Required;
    style: Schema.Attribute.Enumeration<['default', 'gradient', 'form']> &
      Schema.Attribute.DefaultTo<'default'>;
  };
}

export interface SharedCta extends Struct.ComponentSchema {
  collectionName: 'components_shared_ctas';
  info: {
    displayName: 'cta';
    icon: 'phone';
  };
  attributes: {
    button: Schema.Attribute.String;
    button_link: Schema.Attribute.String;
    button2: Schema.Attribute.String;
    button2_link: Schema.Attribute.String;
    desc: Schema.Attribute.String;
    list_values: Schema.Attribute.Text;
    style: Schema.Attribute.Enumeration<['light', 'dark']> &
      Schema.Attribute.DefaultTo<'light'>;
    title: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

export interface SharedGlossary extends Struct.ComponentSchema {
  collectionName: 'components_shared_glossaries';
  info: {
    displayName: 'glossary';
    icon: 'feather';
  };
  attributes: {
    desc: Schema.Attribute.String;
    img: Schema.Attribute.Media<'images' | 'files' | 'videos' | 'audios'>;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    url: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

export interface SharedList extends Struct.ComponentSchema {
  collectionName: 'components_shared_lists';
  info: {
    displayName: 'list';
  };
  attributes: {
    text: Schema.Attribute.String;
  };
}

export interface SharedLocalizedLabel extends Struct.ComponentSchema {
  collectionName: 'components_shared_localized_labels';
  info: {
    displayName: 'Localized label';
  };
  attributes: {
    aliases: Schema.Attribute.Component<'shared.tag', true>;
    definition: Schema.Attribute.Text;
    label: Schema.Attribute.String & Schema.Attribute.Required;
    language: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        maxLength: 35;
      }>;
  };
}

export interface SharedSeo extends Struct.ComponentSchema {
  collectionName: 'components_shared_seos';
  info: {
    description: '';
    displayName: 'Seo';
    icon: 'allergies';
    name: 'Seo';
  };
  attributes: {
    metaDescription: Schema.Attribute.Text & Schema.Attribute.Required;
    metaTitle: Schema.Attribute.String & Schema.Attribute.Required;
    shareImage: Schema.Attribute.Media<'images'>;
  };
}

export interface SharedSocial extends Struct.ComponentSchema {
  collectionName: 'components_shared_socials';
  info: {
    displayName: 'social';
    icon: 'chartCircle';
  };
  attributes: {
    icon: Schema.Attribute.Media<'images' | 'files' | 'videos' | 'audios'>;
    link: Schema.Attribute.String;
  };
}

export interface SharedTag extends Struct.ComponentSchema {
  collectionName: 'components_shared_tags';
  info: {
    displayName: 'tag';
    icon: 'priceTag';
  };
  attributes: {
    tag: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

declare module '@strapi/strapi' {
  export module Public {
    export interface ComponentSchemas {
      'gallery.business-question': GalleryBusinessQuestion;
      'gallery.metric-input': GalleryMetricInput;
      'gallery.metric-question': GalleryMetricQuestion;
      'gallery.metric-source': GalleryMetricSource;
      'shared.banner': SharedBanner;
      'shared.cta': SharedCta;
      'shared.glossary': SharedGlossary;
      'shared.list': SharedList;
      'shared.localized-label': SharedLocalizedLabel;
      'shared.seo': SharedSeo;
      'shared.social': SharedSocial;
      'shared.tag': SharedTag;
    }
  }
}
